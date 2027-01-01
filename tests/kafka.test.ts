import { randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { Admin, Producer } from '@platformatic/kafka';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import * as kafka from '../src/shared/events/kafka.js';
import request from 'supertest';
import { query } from '../src/shared/database/index.js';
import {
  kafkaConfig,
  options,
  publisher,
  setupTopic,
  type KafkaConfig,
} from '../src/shared/events/kafka.js';
import { envelope, type StoredEvent } from '../src/shared/events/payment.js';
import {
  claim,
  finish,
  publishBatch,
  backlog,
  replay,
  type Claim,
} from '../src/modules/transfers/outbox.js';
import { persistNotification } from '../src/modules/notifications/repository.js';
import { consume, handleDelivery } from '../src/modules/notifications/consumer.js';
import { app, checkState, funded, send } from './transfer-fixtures.js';

let config: KafkaConfig;
let writer: ReturnType<typeof publisher>;

beforeEach(async () => {
  const topic = 'payflow-test-' + randomUUID();
  config = { ...kafkaConfig(), topic, group: topic + '-group' };
  await setupTopic(config);
  writer = publisher(config);
}, 30000);

afterEach(async () => {
  await writer?.close();
  const admin = new Admin(options(config));
  try {
    await admin.deleteTopics({ topics: [config.topic] });
  } finally {
    await admin.close();
  }
}, 30000);

async function read(count: number, handler = handleDelivery) {
  const stop = new AbortController();
  const deadline = setTimeout(() => stop.abort(), 20000);
  const seen: { outcome: string; offset: bigint; partition: number }[] = [];
  try {
    await consume(config, stop.signal, async delivery => {
      const outcome = await handler(delivery);
      seen.push({ outcome, offset: delivery.offset, partition: delivery.partition });
      if (seen.length === count) stop.abort();
      return outcome;
    });
    expect(seen).toHaveLength(count);
    return seen;
  } finally {
    clearTimeout(deadline);
  }
}

async function payment() {
  const from = await funded(50);
  const to = await funded(0);
  const response = await send(from, to, 15, 'private-key', 'private-description').expect(201);
  const stored = await query<StoredEvent>('SELECT * FROM payment_outbox WHERE aggregate_id=$1', [
    response.body.transactionId,
  ]);
  expect(stored.rows).toHaveLength(1);
  return { from, to, event: envelope(stored.rows[0]!) };
}

it('drains one in-flight receipt on heartbeat stall, then resumes at the next committed partition offset', async () => {
  const { event } = await payment();
  const [claimed] = await claim(1);
  expect(claimed?.event_id).toBe(event.eventId);
  const producer = new Producer({ ...options(config), acks: -1 });
  try {
    await producer.send({
      messages: [event, event].map(value => ({
        topic: config.topic,
        partition: 1,
        value: Buffer.from(JSON.stringify(value)),
      })),
    });
  } finally {
    await producer.close();
  }
  expect(await finish(claimed!, true)).toBe(true);
  const client = kafka.subscriber(config);
  const factory = vi.spyOn(kafka, 'subscriber').mockReturnValueOnce(client);
  const seen: bigint[] = [];
  try {
    await expect(
      consume(config, AbortSignal.timeout(20000), async message => {
        seen.push(message.offset);
        // Inject only the control signal. Delivery, commit and group rejoin use real Kafka.
        Reflect.apply(client.emit, client, ['consumer:heartbeat:stalled', {}]);
        return handleDelivery(message);
      })
    ).rejects.toThrow('Notification subscription interrupted');
  } finally {
    factory.mockRestore();
  }
  expect(seen).toEqual([0n]);
  expect(await read(1)).toEqual([{ offset: 1n, partition: 1, outcome: 'duplicate' }]);
  expect(
    (await query('SELECT FROM notifications WHERE event_id=$1', [event.eventId])).rowCount
  ).toBe(1);
  expect((await query('SELECT * FROM reconciliation_issues')).rowCount).toBe(0);
});

it('recovers an exited publisher after broker ACK, fences stale writes and deduplicates across consumer restarts', async () => {
  const { from, to, event } = await payment();
  await send(from, to, 15, 'private-key', 'private-description').expect(201);
  expect((await backlog())?.pending).toBe('1');
  // A separate process exits after a real broker ACK, before calling finish().
  const child = `
    const {claim} = require('./src/modules/transfers/outbox.ts');
    const {publisher} = require('./src/shared/events/kafka.ts');
    const {envelope} = require('./src/shared/events/payment.ts');
    if (!/^payflow_test_[a-f0-9]{32}$/.test(process.env.DB_NAME)) throw Error('unsafe database');
    (async () => {
      const [row] = await claim(1);
      const producer = publisher(JSON.parse(process.argv[1]));
      await producer.publish(envelope(row));
      process.exit(0);
    })().catch(() => process.exit(1));
  `;
  await promisify(execFile)(
    process.execPath,
    ['--import', 'tsx', '-e', child, JSON.stringify(config)],
    {
      env: { ...process.env },
      timeout: 20000,
    }
  );
  expect(await claim()).toEqual([]);
  const first = await read(1, async message => {
    expect(JSON.parse(message.value!.toString())).toEqual({
      eventId: event.eventId,
      aggregateId: event.aggregateId,
      eventType: 'payment.completed',
      occurredAt: event.occurredAt,
      schemaVersion: 1,
      payload: { amountPaise: 15 },
    });
    return handleDelivery(message);
  });
  expect(first[0].outcome).toBe('created');
  // Advance only this test lease, leaving the event immutable.
  const abandoned = (
    await query<Claim>('UPDATE payment_outbox SET ready_at=now() WHERE event_id=$1 RETURNING *', [
      event.eventId,
    ])
  ).rows[0]!;
  const [replacement] = await claim(1);
  expect(await finish(abandoned, false)).toBe(false);
  await writer.publish(envelope(replacement!));
  expect(await finish(replacement!, true)).toBe(true);
  const second = await read(1);
  expect(second).toEqual([
    { outcome: 'duplicate', partition: first[0].partition, offset: first[0].offset + 1n },
  ]);
  expect(
    (await query('SELECT * FROM notifications WHERE event_id=$1', [event.eventId])).rowCount
  ).toBe(1);
  await expect(
    query('UPDATE payment_outbox SET published_at=NULL WHERE event_id=$1', [event.eventId])
  ).rejects.toMatchObject({ code: '23514' });
  await checkState(from, to, 35, 15, 1);
});

it('redelivers the same offset after notification commit without Kafka commit and restricts HTTP retrieval', async () => {
  const { from, to, event } = await payment();
  expect(await publishBatch(writer.publish)).toEqual({ claimed: 1, published: 1 });
  let position: bigint | undefined;
  await expect(
    read(1, async delivery => {
      position = delivery.offset;
      return handleDelivery({
        ...delivery,
        commit() {
          throw new Error('offset interrupted');
        },
      });
    })
  ).rejects.toThrow('offset interrupted');
  expect((await read(1))[0]).toMatchObject({ outcome: 'duplicate', offset: position });
  const path = '/api/v1/notifications';
  const detail = path + '/' + event.eventId;
  await request(app).get(path).expect(401);
  await request(app).get(detail).expect(401);
  const get = (token: string, url = path) => request(app).get(url).auth(token, { type: 'bearer' });
  await get(from.token, detail).expect(404);
  await get((await funded(0)).token, detail).expect(404);
  expect((await get(from.token).expect(200)).body.notifications).toEqual([]);
  await get(to.token, path + '?limit=101').expect(400);
  await get(to.token, path + '?userId=' + randomUUID()).expect(400);
  const response = await get(to.token, detail).expect(200);
  expect(response.body).toEqual({
    type: 'payment.received',
    transactionId: event.aggregateId,
    eventId: event.eventId,
    amountPaise: 15,
    createdAt: expect.any(String),
  });
  expect((await get(to.token).expect(200)).body.notifications).toEqual([response.body]);
});

it('publishes disjoint batches concurrently with no PostgreSQL lock during broker I/O', async () => {
  const from = await funded(100);
  const to = await funded(0);
  await Promise.all(Array.from({ length: 6 }, (_, i) => send(from, to, 2, 'p' + i).expect(201)));
  const other = publisher(config);
  const ids = new Set<string>();
  let release!: () => void;
  const gate = new Promise<void>(resolve => {
    release = resolve;
  });
  const timer = setTimeout(release, 5000);
  const publishWith = (producer: typeof writer) => async (event: ReturnType<typeof envelope>) => {
    ids.add(event.eventId);
    if (ids.size === 6) release();
    await gate;
    expect(ids.size).toBe(6);
    await query('SELECT * FROM payment_outbox WHERE event_id=$1 FOR UPDATE NOWAIT', [
      event.eventId,
    ]);
    await producer.publish(event);
  };
  try {
    const batches = await Promise.all([
      publishBatch(publishWith(writer), 3),
      publishBatch(publishWith(other), 3),
    ]);
    expect(batches).toEqual([
      { claimed: 3, published: 3 },
      { claimed: 3, published: 3 },
    ]);
  } finally {
    clearTimeout(timer);
    await other.close();
  }
  expect((await read(6)).map(r => r.outcome)).toEqual(Array(6).fill('created'));
  await checkState(from, to, 88, 12, 6);
  expect((await query('SELECT * FROM reconciliation_issues')).rows).toEqual([]);
});

it('quarantines invalid JSON, unsupported versions and forged amounts before advancing offsets', async () => {
  const { event, from, to } = await payment();
  const producer = new Producer({ ...options(config), acks: -1 });
  try {
    await producer.send({
      messages: [
        'bad-json',
        JSON.stringify({ ...event, schemaVersion: 2, secret: 'discard' }),
        JSON.stringify({ ...event, payload: { amountPaise: 12 } }),
      ].map(value => ({
        topic: config.topic,
        partition: 0,
        value: Buffer.from(value),
      })),
    });
  } finally {
    await producer.close();
  }
  await query('ALTER TABLE notification_dead_letters RENAME TO offline_letters');
  try {
    await expect(read(1)).rejects.toMatchObject({ code: '42P01' });
  } finally {
    await query('ALTER TABLE offline_letters RENAME TO notification_dead_letters');
  }
  expect((await read(3)).map(r => r.outcome)).toEqual([
    'invalid_event',
    'invalid_event',
    'unknown_completion',
  ]);
  const dead = await query(
    'SELECT * FROM notification_dead_letters WHERE topic=$1 ORDER BY record_offset',
    [config.topic]
  );
  expect(dead.rows).toMatchObject([
    { record_offset: '0', event_id: null },
    { event_id: event.eventId, reason: 'invalid_event' },
    { event_id: event.eventId, aggregate_id: event.aggregateId, reason: 'unknown_completion' },
  ]);
  expect(JSON.stringify(dead.rows)).not.toContain('discard');
  expect(
    (await query('SELECT * FROM notifications WHERE event_id=$1', [event.eventId])).rowCount
  ).toBe(0);
  expect((await publishBatch(writer.publish)).published).toBe(1);
  expect((await read(1))[0].outcome).toBe('created');
  await checkState(from, to, 35, 15, 1);
});

it('bounds persistence retries, keeps a durable failure, and replays only a canonical published event', async () => {
  const { event, from, to } = await payment();
  await expect(replay(event.eventId, writer.publish)).rejects.toThrow('No published');
  expect((await publishBatch(writer.publish)).published).toBe(1);
  await query(`CREATE SEQUENCE persistence_attempt;
    CREATE FUNCTION refuse_notice() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      PERFORM nextval('persistence_attempt');
      RAISE EXCEPTION 'interrupted';
    END; $$;
    CREATE TRIGGER refuse BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION refuse_notice()`);
  try {
    expect((await read(1))[0].outcome).toBe('retries_exhausted');
    expect((await query('SELECT last_value FROM persistence_attempt')).rows[0].last_value).toBe(
      '3'
    );
  } finally {
    await query('DROP TRIGGER refuse ON notifications');
  }
  const dead = await query('SELECT * FROM notification_dead_letters WHERE topic=$1', [
    config.topic,
  ]);
  expect(dead.rows).toMatchObject([{ reason: 'retries_exhausted', event_id: event.eventId }]);
  expect((await backlog())?.published_without_notification).toBe('1');
  await replay(event.eventId, writer.publish);
  await replay(event.eventId, writer.publish);
  expect((await read(2)).map(r => r.outcome)).toEqual(['created', 'duplicate']);
  expect((await backlog())?.published_without_notification).toBe('0');
  await checkState(from, to, 35, 15, 1);
});

it('retries a transient write before committing and serializes concurrent notification inserts', async () => {
  const { event } = await payment();
  await query(`CREATE SEQUENCE temporary_failure;
    CREATE FUNCTION refuse_once() RETURNS trigger LANGUAGE plpgsql AS $$
    BEGIN
      IF nextval('temporary_failure')=1 THEN
        RAISE EXCEPTION 'try again' USING ERRCODE='40001';
      END IF;
      RETURN NEW;
    END; $$;
    CREATE TRIGGER temporary BEFORE INSERT ON notifications FOR EACH ROW EXECUTE FUNCTION refuse_once()`);
  try {
    expect((await publishBatch(writer.publish)).published).toBe(1);
    expect((await read(1))[0].outcome).toBe('created');
    expect((await query('SELECT last_value FROM temporary_failure')).rows[0].last_value).toBe('2');
    expect(
      (await query('SELECT FROM notification_dead_letters WHERE event_id=$1', [event.eventId]))
        .rowCount
    ).toBe(0);
  } finally {
    await query('DROP TRIGGER temporary ON notifications');
  }
  const other = await payment();
  expect((await publishBatch(writer.publish)).published).toBe(1);
  const outcomes = await Promise.all(
    Array.from({ length: 5 }, () => persistNotification(other.event))
  );
  expect(outcomes.sort()).toEqual(['created', 'duplicate', 'duplicate', 'duplicate', 'duplicate']);
  expect((await read(1))[0].outcome).toBe('duplicate');
});
