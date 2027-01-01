import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { completionSchema } from '../../shared/events/payment.js';
import { subscriber, type KafkaConfig } from '../../shared/events/kafka.js';
import { logger } from '../../shared/logging/index.js';
import { consumerRecovery, workerState } from '../../shared/metrics.js';
import { overdueReceipt, persistNotification, quarantine, type Position } from './repository.js';

export interface Delivery extends Position {
  value?: Buffer;
  commit(): Promise<void> | void;
}

function decode(value?: Buffer): unknown {
  try {
    return JSON.parse(value?.toString('utf8') ?? '') as unknown;
  } catch {
    return null;
  }
}

const safeId = z.string().uuid().catch('');

// A durable outcome must precede the Kafka offset. If quarantine also fails,
// let the stream fail so a later offset cannot skip this message.
export async function handleDelivery(record: Delivery) {
  const body = decode(record.value);
  const parsed = completionSchema.safeParse(body);
  const ids = z.object({ eventId: safeId, aggregateId: safeId }).safeParse(body);
  const eventId = ids.data?.eventId || null;
  const transactionId = ids.data?.aggregateId || null;
  const context = {
    eventId,
    transactionId,
    partition: record.partition,
    offset: record.offset.toString(),
  };
  let outcome:
    'created' | 'duplicate' | 'invalid_event' | 'unknown_completion' | 'retries_exhausted' =
    'invalid_event';
  if (parsed.success) {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        outcome = await persistNotification(parsed.data);
        break;
      } catch {
        logger.warn({ ...context, attempt }, 'Notification persistence failed');
        outcome = 'retries_exhausted';
        if (attempt < 3) await delay(100 * 2 ** (attempt - 1));
      }
    }
  }
  if (outcome === 'created' || outcome === 'duplicate') {
    logger.info({ ...context, outcome }, 'Notification handled');
  } else {
    const digest = createHash('sha256')
      .update(record.value ?? Buffer.alloc(0))
      .digest('hex');
    await quarantine(record, eventId, transactionId, outcome, digest);
    logger.warn({ ...context, outcome }, 'Notification quarantined');
  }
  await record.commit();
  return outcome;
}

export async function consume(config: KafkaConfig, signal: AbortSignal, handle = handleDelivery) {
  const consumer = subscriber(config);
  let recovering = false;
  try {
    const stream = await consumer.consume({
      topics: [config.topic],
      mode: 'committed',
      fallbackMode: 'earliest',
      autocommit: false,
    });
    logger.info('Notification consumer started');
    workerState(true);
    let busy = false;
    let checking = false;
    let progress = performance.now();
    const stop = () => {
      if (!busy) stream.destroy();
    };
    // Finish the in-flight durable outcome and its explicit offset commit before
    // leaving. Never start a second iterator while this delivery is unsettled.
    const recover = (reason: string) => {
      if (recovering || signal.aborted) return;
      recovering = true;
      consumerRecovery();
      logger.warn({ reason }, 'Rejoining notification group from committed offsets');
      stop();
    };
    const stalled = () => recover('heartbeat_stalled');
    const lost = () => recover('group_lost');
    consumer.on('consumer:heartbeat:stalled', stalled);
    consumer.on('consumer:group:lost', lost);
    const timer = setInterval(() => {
      if (checking || busy || recovering || signal.aborted || performance.now() - progress < 20000)
        return;
      checking = true;
      const observed = progress;
      void overdueReceipt()
        .then(overdue => {
          if (overdue && !busy && observed === progress) recover('receipt_overdue');
        })
        .catch(() => logger.warn('Notification progress check unavailable'))
        .finally(() => {
          checking = false;
        });
    }, 10000);
    timer.unref();
    signal.addEventListener('abort', stop, { once: true });
    try {
      if (signal.aborted) return;
      for await (const message of stream as AsyncIterable<Delivery>) {
        if (signal.aborted || recovering) break;
        busy = true;
        await handle(message);
        progress = performance.now();
        workerState(!recovering, true);
        busy = false;
        if (signal.aborted || recovering) break;
      }
      if (recovering) throw new Error('Notification subscription interrupted');
    } finally {
      clearInterval(timer);
      // Fence an unfinished SQL probe from a previous consumer generation.
      progress = -1;
      consumer.off('consumer:heartbeat:stalled', stalled);
      consumer.off('consumer:group:lost', lost);
      signal.removeEventListener('abort', stop);
    }
  } finally {
    await consumer.close(true);
  }
}
