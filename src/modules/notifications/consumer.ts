import { createHash } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { z } from 'zod';
import { completionSchema } from '../../shared/events/payment.js';
import { subscriber, type KafkaConfig } from '../../shared/events/kafka.js';
import { logger } from '../../shared/logging/index.js';
import { workerState } from '../../shared/metrics.js';
import { persistNotification, quarantine, type Position } from './repository.js';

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
    const stop = () => {
      if (!busy) stream.destroy();
    };
    signal.addEventListener('abort', stop, { once: true });
    try {
      if (signal.aborted) return;
      for await (const message of stream as AsyncIterable<Delivery>) {
        if (signal.aborted) break;
        busy = true;
        await handle(message);
        workerState(true, true);
        busy = false;
        if (signal.aborted) break;
      }
    } finally {
      signal.removeEventListener('abort', stop);
    }
  } finally {
    await consumer.close();
  }
}
