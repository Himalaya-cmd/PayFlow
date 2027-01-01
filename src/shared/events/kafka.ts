import 'dotenv/config';
import { setTimeout as delay } from 'node:timers/promises';
import { Admin, Consumer, Producer } from '@platformatic/kafka';
import { z } from 'zod';
import type { Completion } from './payment.js';

const name = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9._-]{0,199}$/);
const settings = z.object({
  host: z.string().regex(/^[a-zA-Z0-9.-]+$/).default('127.0.0.1'),
  port: z.coerce.number().int().min(1).max(65535).default(9092),
  topic: name.default('payflow.payments.v1'),
  group: name.default('payflow.notifications.v1'),
});

// Only the event processes depend on Kafka configuration.
export function kafkaConfig() {
  const parsed = settings.safeParse({
    host: process.env['KAFKA_HOST'],
    port: process.env['KAFKA_PORT'],
    topic: process.env['KAFKA_TOPIC'],
    group: process.env['KAFKA_GROUP'],
  });
  if (!parsed.success) throw new Error('Invalid Kafka configuration');
  return parsed.data;
}
export type KafkaConfig = z.infer<typeof settings>;

export function options(config: KafkaConfig) {
  return {
    clientId: 'payflow',
    bootstrapBrokers: [config.host + ':' + config.port],
    timeout: 5000,
    retries: 2,
    retryDelay: 200,
    autocreateTopics: false,
  };
}

export async function setupTopic(config: KafkaConfig) {
  const admin = new Admin(options(config));
  try {
    if (!(await admin.listTopics()).includes(config.topic)) {
      await admin.createTopics({ topics: [config.topic], partitions: 3, replicas: 1 });
    }
    // Topic creation can return before the broker knows all partition leaders.
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      const metadata = await admin
        .metadata({ topics: [config.topic], forceUpdate: true, retries: 0 })
        .catch(() => undefined);
      const partitions = metadata?.topics.get(config.topic)?.partitions;
      if (partitions?.length && partitions.every(p => p.leader >= 0)) return;
      await delay(100);
    }
    throw new Error('Kafka topic unavailable');
  } finally {
    await admin.close();
  }
}

export function publisher(config: KafkaConfig) {
  const producer = new Producer({ ...options(config), acks: -1, sendTimeout: 5000 });
  return {
    publish: async (event: Completion) => {
      const result = await producer.send({
        messages: [
          {
            topic: config.topic,
            key: Buffer.from(event.aggregateId),
            value: Buffer.from(JSON.stringify(event)),
          },
        ],
      });
      const ack = result.offsets?.[0];
      if (!ack || ack.topic !== config.topic || ack.offset < 0n) {
        throw new Error('Missing Kafka acknowledgement');
      }
    },
    close: () => producer.close(),
  };
}

export function subscriber(config: KafkaConfig) {
  return new Consumer({
    ...options(config),
    groupId: config.group,
    heartbeatStallTimeout: 12000,
    sessionTimeout: 15000,
    heartbeatInterval: 3000,
    autocommit: false,
    keepPositionsOnRebalance: false,
    maxWaitTime: 500,
  });
}
