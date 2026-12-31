// Run from frontend via npm run e2e after building the backend.
// Only the disposable database and topic named below are eligible for cleanup.
import { randomBytes, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { mkdir } from 'node:fs/promises';
import { resolve } from 'node:path';
import { build, preview } from 'vite';
import { chromium, expect } from '@playwright/test';
import { exercise } from './flows.mjs';

const backend = createRequire(resolve('../package.json'));
backend('dotenv').config({ path: resolve('../.env') });
const env = process.env;
delete env.REDIS_URL;
const admin = new (backend('pg').Client)({
  host: env.DB_HOST ?? 'localhost',
  port: Number(env.DB_PORT ?? 5434),
  user: env.DB_USER ?? 'payflow',
  password: env.DB_PASSWORD,
  database: env.DB_NAME ?? 'payflow',
  connectionTimeoutMillis: 5000,
});
const name = 'payflow_test_' + randomUUID().replaceAll('-', '');
const reviewer = 'payflow_review_' + randomUUID().replaceAll('-', '');
env.REVIEW_ROLE = reviewer;
let roleCreated = false;
const topic = 'payflow-web-' + randomUUID();
const base = 'http://127.0.0.1:5177';
const password = randomBytes(24).toString('hex');
Object.assign(env, {
  DB_NAME: name,
  NODE_ENV: 'test',
  BROWSER_ORIGIN: base,
  JWT_ACCESS_SECRET: randomBytes(32).toString('hex'),
  JWT_REFRESH_SECRET: randomBytes(32).toString('hex'),
  JWT_ACCESS_EXPIRY: '15m',
  JWT_REFRESH_EXPIRY: '7d',
  LOG_LEVEL: 'fatal',
  LOG_PRETTY: 'false',
  KAFKA_TOPIC: topic,
  KAFKA_GROUP: topic + '-notify',
  FRAUD_LARGE_PAISE: '100000',
  FRAUD_MAX_FAILURES: '8',
  FRAUD_MAX_PAYMENTS: '20',
  FRAUD_VELOCITY_PAISE: '300000',
  PAYMENT_LIMIT: '120',
  REGISTER_LIMIT: '15',
  LOGIN_LIMIT: '20',
  REFRESH_LIMIT: '60',
});
const db = backend('./dist/shared/database/index.js');
const { createApp } = backend('./dist/app.js');
const { setupTopic, kafkaConfig, options, publisher } = backend('./dist/shared/events/kafka.js');
const { publishBatch } = backend('./dist/modules/transfers/outbox.js');
const { consume } = backend('./dist/modules/notifications/consumer.js');
const config = kafkaConfig();
const broker = new (backend('@platformatic/kafka').Admin)(options(config));
const producer = publisher(config);
const stop = new AbortController();
const tasks = [];
let created = false,
  provisioned = false,
  api,
  web,
  browser,
  workerError;
async function relay() {
  while (!stop.signal.aborted) {
    await publishBatch(producer.publish);
    await delay(150);
  }
}
await admin.connect();
try {
  await admin.query('CREATE DATABASE ' + name);
  created = true;
  if ((await db.query('SELECT current_database() AS name')).rows[0].name !== name)
    throw Error('Wrong test database');
  await db.runMigrations();
  await admin.query('CREATE ROLE ' + reviewer + ' NOLOGIN');
  roleCreated = true;
  await db.query('GRANT USAGE ON SCHEMA public TO ' + reviewer);
  await db.query(
    'GRANT SELECT ON operators,review_payments,review_health,review_dead,operator_audit,reconciliation_runs TO ' +
      reviewer
  );
  await promisify(execFile)(process.execPath, ['dist/cli/demo.js', 'sender', '50000'], {
    cwd: resolve('..'),
    env: { ...env, NODE_ENV: 'development', PAYFLOW_DEMO: 'allow', DEMO_PASSWORD: password },
    timeout: 30000,
  });
  await setupTopic(config);
  provisioned = true;
  for (const task of [consume(config, stop.signal), relay()]) {
    tasks.push(
      task.catch(e => {
        if (!stop.signal.aborted) workerError = e;
      })
    );
  }
  api = createApp().listen(0, '127.0.0.1');
  await once(api, 'listening');
  env.VITE_API_ORIGIN = 'http://127.0.0.1:' + api.address().port;
  // Build a separate static bundle for this run. Never point the user's dist at a test API.
  const settings = { build: { outDir: 'test-results/app' }, logLevel: 'error', mode: 'production' };
  // Vite's JSX transform and React must agree on the production runtime.
  env.NODE_ENV = 'production';
  try {
    await build(settings);
  } finally {
    env.NODE_ENV = 'test';
  }
  web = await preview({
    ...settings,
    preview: { host: '127.0.0.1', port: 5177, strictPort: true },
  });
  browser = await chromium.launch({ channel: env.PAYFLOW_BROWSER || 'chrome', headless: true });
  await mkdir('test-results', { recursive: true });
  await exercise({ browser, base, password, db });
  if (workerError) throw Error('Kafka worker failed');
  await expect
    .poll(
      async () =>
        (
          await db.query(
            'SELECT count(*)::int AS count FROM payment_outbox WHERE published_at IS NULL'
          )
        ).rows[0].count
    )
    .toBe(0);
  await expect
    .poll(
      async () =>
        (await db.query('SELECT count(*)::int AS count FROM notifications')).rows[0].count,
      { timeout: 20000 }
    )
    .toBe(3);
  const result = (
    await db.query(`SELECT (SELECT count(*)::int FROM reconciliation_issues) AS issues,
 (SELECT count(*)::int FROM transactions) AS payments,(SELECT count(*)::int FROM ledger_entries) AS entries,
 (SELECT sum(balance)::text FROM wallets) AS total,(SELECT count(*)::int FROM notifications) AS notifications,
 (SELECT count(*)::int FROM notification_dead_letters) AS dead`)
  ).rows[0];
  expect(result).toEqual({
    issues: 0,
    payments: 3,
    entries: 6,
    total: '1000050000', // V016 treasury plus the sender opening
    notifications: 3,
    dead: 0,
  });
  console.log('PASS post-browser reconciliation, three pairs and receipts, conserved openings');
} finally {
  stop.abort();
  await Promise.allSettled([browser?.close(), ...tasks]);
  web?.httpServer.close();
  web?.httpServer.closeAllConnections();
  api?.close();
  api?.closeAllConnections();
  try {
    await producer.close();
    if (provisioned) await broker.deleteTopics({ topics: [topic] });
  } finally {
    await Promise.all([broker.close(), db.closePool()]);
    try {
      if (created) await admin.query('DROP DATABASE ' + name);
      if (roleCreated) await admin.query('DROP ROLE ' + reviewer);
    } finally {
      await admin.end();
    }
  }
}
