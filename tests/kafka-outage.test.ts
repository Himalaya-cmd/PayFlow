import { randomUUID } from 'node:crypto';
import { createServer } from 'node:net';
import { once } from 'node:events';
import { Admin } from '@platformatic/kafka';
import { it, expect, vi } from 'vitest';
import { query } from '../src/shared/database/index.js';
import { kafkaConfig, options, publisher, setupTopic } from '../src/shared/events/kafka.js';
import { publishBatch } from '../src/modules/transfers/outbox.js';
import { consume, handleDelivery } from '../src/modules/notifications/consumer.js';
import { checkState, funded, send } from './transfer-fixtures.js';

it('commits a payment during Kafka outage and delivers the queued completion on recovery', async () => {
  const topic = 'payflow-test-' + randomUUID();
  const config = { ...kafkaConfig(), topic, group: topic + '-group' };
  // Normal runs isolate an unavailable bootstrap socket. In the operator drill
  // the real Compose broker is already stopped and will be started externally.
  const drill = process.env['PAYFLOW_BROKER_DRILL'] === '1';
  const disconnected = createServer(socket => socket.destroy());
  disconnected.listen(0, '127.0.0.1');
  await once(disconnected, 'listening');
  const address = disconnected.address();
  if (!address || typeof address === 'string') throw Error('Missing listener');
  const offline = publisher(drill ? config : { ...config, port: address.port });
  const a = await funded(40);
  const b = await funded(0);
  try {
    await send(a, b, 100, 'declined').expect(422);
    await send(a, b, 19).expect(201);
    await checkState(a, b, 21, 19, 1);
    expect(await publishBatch(offline.publish)).toEqual({ claimed: 1, published: 0 });
    const pending = await query(
      `SELECT attempts,lease_id,published_at,ready_at>occurred_at AS backed_off FROM payment_outbox`
    );
    expect(pending.rows).toEqual([
      { attempts: 1, lease_id: null, published_at: null, backed_off: true },
    ]);
  } finally {
    disconnected.close();
    if (!drill) await offline.close();
  }
  if (drill) {
    console.info('Offline transfer verified. Start the local Kafka service.');
    await vi.waitFor(() => setupTopic(config), { timeout: 90000, interval: 1000 });
  } else {
    await setupTopic(config);
  }
  const producer = drill ? offline : publisher(config);
  const admin = new Admin(options(config));
  try {
    await vi.waitFor(
      async () => {
        expect((await query('SELECT 1 FROM payment_outbox WHERE ready_at<=now()')).rowCount).toBe(
          1
        );
      },
      { timeout: 5000, interval: 100 }
    );
    expect(await publishBatch(producer.publish)).toEqual({ claimed: 1, published: 1 });
    const stop = new AbortController();
    let handled = false;
    await consume(
      config,
      AbortSignal.any([stop.signal, AbortSignal.timeout(20000)]),
      async message => {
        const result = await handleDelivery(message);
        expect(result).toBe('created');
        handled = true;
        stop.abort();
        return result;
      }
    );
    expect(handled).toBe(true);
    await checkState(a, b, 21, 19, 1);
  } finally {
    await producer.close();
    try {
      await admin.deleteTopics({ topics: [topic] });
    } finally {
      await admin.close();
    }
  }
}, 150000);
