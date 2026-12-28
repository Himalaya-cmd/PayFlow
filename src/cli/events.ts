import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { backlog, publishBatch, replay } from '../modules/transfers/outbox.js';
import { consume } from '../modules/notifications/consumer.js';
import { closePool } from '../shared/database/index.js';
import { kafkaConfig, publisher, setupTopic } from '../shared/events/kafka.js';
import { logger } from '../shared/logging/index.js';
import { monitor, workerState } from '../shared/metrics.js';

const shutdown = new AbortController();
const signal = shutdown.signal;
for (const name of ['SIGINT', 'SIGTERM'] as const) {
  process.once(name, () => {
    shutdown.abort();
    setTimeout(() => process.exit(1), 30000).unref();
  });
}

async function supervise(role: string, work: () => Promise<number>) {
  let failures = 0;
  const exporter = monitor(role === 'notifications' ? 'notifications' : 'outbox');
  const heartbeat = setInterval(() => {
    logger.info({ role, failures }, 'Worker process alive');
  }, 30000);
  try {
    logger.info({ role }, 'Worker starting');
    while (!signal.aborted) {
      let wait;
      try {
        wait = await work();
        failures = 0;
      } catch {
        if (signal.aborted) break;
        failures++;
        workerState(false);
        wait = Math.min(30000, 500 * 2 ** Math.min(failures, 6));
        logger.error({ role, failures, retryMs: wait }, 'Worker operation failed');
      }
      if (wait && !signal.aborted) {
        await delay(wait, undefined, { signal }).catch(error => {
          if (!signal.aborted) throw error;
        });
      }
    }
  } finally {
    clearInterval(heartbeat);
    exporter?.close();
    logger.info({ role }, 'Worker stopped');
  }
}

async function main() {
  const role = process.argv[2];
  if (role === 'status') {
    logger.info(await backlog(), 'Payment event status');
    return;
  }
  const config = kafkaConfig();
  if (role === 'setup') {
    await setupTopic(config);
    logger.info({ topic: config.topic }, 'Payment topic ready');
    return;
  }
  if (role === 'notifications') {
    await supervise(role, async () => {
      await consume(config, signal);
      return 1000;
    });
    return;
  }
  const producer = publisher(config);
  try {
    if (role === 'replay') {
      await replay(z.string().uuid().parse(process.argv[3]), producer.publish);
    } else if (role === 'outbox') {
      await supervise(role, async () => {
        const { claimed, published } = await publishBatch(producer.publish);
        workerState(claimed === published, published > 0);
        return claimed === 0 || published < claimed ? 500 : 0;
      });
    } else {
      throw new Error('Unknown command');
    }
  } finally {
    await producer.close();
  }
}

async function run() {
  try {
    await main();
  } finally {
    await closePool();
  }
}

run().catch(() => {
  logger.error('Event command failed. Check configuration, schema, broker and arguments');
  process.exitCode = 1;
});
