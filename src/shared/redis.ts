import { Redis } from 'ioredis';
import { z } from 'zod';
import { config } from './config/index.js';
let connection: Redis | undefined;
let retryAt = 0;
let connecting: Promise<void> | undefined;
const endpointSchema = z
  .string()
  .regex(/^rediss?:\/\//)
  .optional();
export const redisStats = { fallbacks: 0, hits: 0, misses: 0 };
export function disconnectRedis() {
  connection?.disconnect();
  connection = undefined;
}
export function createRedis(endpoint: string) {
  const client = new Redis(endpoint, {
    lazyConnect: true,
    enableOfflineQueue: false,
    connectTimeout: 350,
    commandTimeout: 500,
    retryStrategy: () => null,
    maxRetriesPerRequest: 0,
  });
  client.on('error', () => {
    /* Never log connection strings. */
  });
  return client;
}
async function optional<T>(work: (client: Redis) => Promise<T>): Promise<T | undefined> {
  const url = endpointSchema.parse(process.env['REDIS_URL'] || undefined);
  if (!url) return;
  if (Date.now() < retryAt) {
    redisStats.fallbacks++;
    return;
  }
  try {
    if (!connection || connection.status === 'end') connection = createRedis(url);
    if (connection.status === 'wait')
      connecting = connection.connect().finally(() => {
        connecting = undefined;
      });
    if (connecting) await connecting;
    if (connection.status !== 'ready') {
      redisStats.fallbacks++;
      return;
    }
    return await work(connection);
  } catch {
    retryAt = Date.now() + 2000;
    redisStats.fallbacks++;
    disconnectRedis();
    return;
  }
}

// Token units are milliseconds times capacity. One request costs 60000.
// A single server clock and atomic script cover every API replica.
const script = `
local t=redis.call('TIME')
local now=t[1]*1000+math.floor(t[2]/1000)
local capacity=tonumber(ARGV[1])
local row=redis.call('HMGET',KEYS[1],'credit','updated')
local elapsed=math.max(0,now-(tonumber(row[2]) or now))
local credit=math.min(capacity*60000,(tonumber(row[1]) or capacity*60000)+elapsed*capacity)
local wait=0
if credit>=60000 then credit=credit-60000 else wait=math.ceil((60000-credit)/capacity/1000) end
redis.call('HSET',KEYS[1],'credit',credit,'updated',now)
redis.call('PEXPIRE',KEYS[1],120000)
return wait`;
export async function bucket(client: Redis, key: string, limit: number) {
  return Number(
    await client.eval(script, 1, 'pf:' + config.database.name + ':bucket:' + key, limit)
  );
}
export function tokenWait(key: string, limit: number) {
  return optional(c => bucket(c, key, limit));
}

// Only aggregate queue counts and liveness. No payment or permission data.
export async function queueHealth(load: () => Promise<Record<string, unknown>>) {
  const key = 'pf:' + config.database.name + ':queue:v1';
  const value = await optional(c => c.get(key));
  if (value) {
    try {
      const data = z
        .strictObject({
          backlog: z.string(),
          missing: z.string(),
          last_notification: z.string().nullable(),
          merchant_pending: z.string(),
        })
        .parse(JSON.parse(value));
      redisStats.hits++;
      return data;
    } catch {
      /* Invalid cache entries are misses. */
    }
  }
  redisStats.misses++;
  const result = await load();
  await optional(c => c.set(key, JSON.stringify(result), 'EX', 3));
  return result;
}
