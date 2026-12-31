import { it, expect, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { query } from '../src/shared/database/index.js';

it('admits exactly a shared burst across clients, caches only aggregate health and survives Redis loss', async () => {
  const url = 'redis://127.0.0.1:6384';
  vi.stubEnv('REDIS_URL', url);
  const { bucket, createRedis, queueHealth, disconnectRedis } =
    await import('../src/shared/redis.js');
  const { funded, send } = await import('./transfer-fixtures.js');
  const clients = [createRedis(url), createRedis(url)];
  try {
    await Promise.all(clients.map(c => c.connect()));
    const key = randomUUID();
    const results = await Promise.all(
      Array.from({ length: 30 }, (_, i) => bucket(clients[i % 2]!, key, 5))
    );
    expect(results.filter(x => x === 0)).toHaveLength(5);
    const load = vi.fn(async () => ({
      backlog: '5',
      missing: '2',
      last_notification: null,
      merchant_pending: '1',
    }));
    await queueHealth(load);
    await queueHealth(load);
    expect(load).toHaveBeenCalledTimes(1);
    const a = await funded(100),
      b = await funded(0);
    const tx = (await send(a, b, 30).expect(201)).body.transactionId;
    disconnectRedis();
    vi.stubEnv('REDIS_URL', 'redis://127.0.0.1:1');
    expect((await send(a, b, 30).expect(201)).body.transactionId).toBe(tx);
    expect((await query('SELECT * FROM request_limits')).rowCount).toBeGreaterThan(0);
    expect((await query('SELECT * FROM ledger_entries')).rowCount).toBe(2);
    expect((await query('SELECT * FROM reconciliation_issues')).rows).toEqual([]);
  } finally {
    clients.forEach(c => c.disconnect());
    disconnectRedis();
  }
});
it('trusts a single overwriting proxy only by exact socket address', async () => {
  const { createApp } = await import('../src/app.js');
  vi.stubEnv('TRUSTED_PROXY_IP', '192.0.2.1');
  const app = createApp();

  const trust = app.get('trust proxy') as (ip: string, hop: number) => boolean;
  expect(trust('127.0.0.1', 0)).toBe(false);
  expect(trust('::ffff:192.0.2.1', 0)).toBe(true);
  expect(trust('192.0.2.1', 1)).toBe(false);
  await request(app).get('/api/v1/operator').set('X-Forwarded-For', '192.0.2.1').expect(401);
});
