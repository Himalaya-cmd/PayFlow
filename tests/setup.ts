import 'dotenv/config';
import { randomUUID, randomBytes } from 'node:crypto';
import { Client } from 'pg';
import { afterAll } from 'vitest';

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

env['NODE_ENV'] = 'test';
env['DB_NAME'] = name;
env['JWT_ACCESS_SECRET'] = randomBytes(32).toString('hex');
env['JWT_REFRESH_SECRET'] = randomBytes(32).toString('hex');
env['LOG_LEVEL'] = 'fatal';
env['LOG_PRETTY'] = 'false';

const { runMigrations, closePool } = await import('../src/shared/database/index.js');
afterAll(async () => {
  try {
    await closePool();
    await admin.query(`DROP DATABASE ${name}`);
  } finally {
    await admin.end();
  }
});
await runMigrations();
