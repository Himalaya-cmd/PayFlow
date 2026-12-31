import 'dotenv/config';
import { randomUUID, randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { afterAll, vi } from 'vitest';

const env = process.env;
const name = 'payflow_test_' + randomUUID().replaceAll('-', '');
const admin = new Client({
  host: env['DB_HOST'] ?? 'localhost',
  port: Number(env['DB_PORT'] ?? 5434),
  database: env['DB_NAME'] ?? 'payflow',
  user: env['DB_USER'] ?? 'payflow',
  password: env['DB_PASSWORD'],
  connectionTimeoutMillis: 5000,
});
await admin.connect();
try {
  await admin.query(`CREATE DATABASE ${name}`);
} catch (error) {
  await admin.end();
  throw error;
}

vi.stubEnv('NODE_ENV', 'test');
vi.stubEnv('REDIS_URL',undefined);
vi.stubEnv('TRUSTED_PROXY_IP',undefined);
vi.stubEnv('BROWSER_ORIGIN', 'http://localhost:5173');
for (const name of [
  'REGISTER_LIMIT',
  'LOGIN_LIMIT',
  'REFRESH_LIMIT',
  'PAYMENT_LIMIT',
  'FRAUD_WINDOW_SECONDS',
  'FRAUD_MAX_FAILURES',
  'FRAUD_MAX_PAYMENTS',
  'FRAUD_LARGE_PAISE',
  'FRAUD_VELOCITY_PAISE',
])
  vi.stubEnv(name, undefined);
vi.stubEnv('DB_NAME', name);
vi.stubEnv('JWT_ACCESS_SECRET', randomBytes(32).toString('hex'));
vi.stubEnv('JWT_REFRESH_SECRET', randomBytes(32).toString('hex'));
vi.stubEnv('JWT_ACCESS_EXPIRY', '15m');
vi.stubEnv('JWT_REFRESH_EXPIRY', '7d');
vi.stubEnv('LOG_LEVEL', 'fatal');
vi.stubEnv('LOG_PRETTY', 'false');

async function cleanup() {
  try {
    const { closePool } = await import('../src/shared/database/pool.js');
    await closePool();
  } finally {
    vi.unstubAllEnvs();
    try {
      await admin.query(`DROP DATABASE ${name}`);
    } finally {
      await admin.end();
    }
  }
}

try {
  const { runMigrations, query } = await import('../src/shared/database/index.js');
  const db = await query('SELECT current_database() AS name');
  if (db.rows[0]?.['name'] !== name) throw new Error('Test database mismatch');
  await runMigrations();
} catch (error) {
  await cleanup();
  throw error;
}
afterAll(cleanup);
