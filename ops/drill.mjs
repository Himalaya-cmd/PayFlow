// One freshly provisioned, disposable deployment per run. No user-supplied targets.
import { execFileSync } from 'node:child_process';
import { randomUUID, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { request } from 'node:https';
import { setTimeout as delay } from 'node:timers/promises';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import { lab } from './reliability.mjs';
import { hashSync } from 'bcryptjs';

process.chdir(fileURLToPath(new URL('.', import.meta.url)));
const project = 'payflow-v1-drill';
const compose = [
  'compose',
  '-p',
  project,
  '--env-file',
  'private.env',
  '-f',
  'production.yml',
  '-f',
  'drill.yml',
  ...(['lab', 'inspect'].includes(process.argv[2]) ? ['-f', 'reliability.yml'] : []),
];
const invoke = (args, input, vars = {}) =>
  execFileSync('docker', [...compose, ...args], {
    input,
    encoding: 'utf8',
    timeout: 180000,
    env: { ...process.env, ...vars },
    stdio: ['pipe', 'pipe', 'inherit'],
  }).trim();
const sql = input =>
  invoke(
    [
      'exec',
      '-T',
      'postgres',
      'psql',
      '-XAtq',
      '-v',
      'ON_ERROR_STOP=1',
      '-U',
      'provisioner',
      '-d',
      'payflow',
    ],
    input + ';'
  );
const base = 'https://localhost:8443';
const ca = readFileSync('secrets/cert');
const api = (path, body, token, lose = false) =>
  new Promise((resolve, reject) => {
    const req = request(
      base + '/api/v1/' + path,
      {
        ca,
        agent: false,
        family: 4,
        method: body ? 'POST' : 'GET',
        headers: {
          Origin: base,
          'X-PayFlow-CSRF': '1',
          'Content-Type': 'application/json',
          ...(token ? { Authorization: 'Bearer ' + token } : {}),
        },
      },
      res => {
        if (lose) {
          // Express sends these headers only after PostgreSQL confirms commit.
          assert.equal(res.statusCode, 201);
          res.destroy();
          resolve({ status: 'lost' });
          return;
        }
        let data = '';
        res.on('data', chunk => (data += chunk));
        res.on('end', () => {
          try {
            resolve({ status: res.statusCode, body: JSON.parse(data) });
          } catch {
            reject(Error('Non-JSON response ' + res.statusCode));
          }
        });
      }
    );
    req.on('error', () => reject(Error('API unavailable')));
    req.setTimeout(60000, () => req.destroy());
    req.end(body ? JSON.stringify(body) : undefined);
  });
async function poll(label, fn, timeout = 240000) {
  const end = Date.now() + timeout;
  do {
    if (await fn()) return;
    await delay(1500);
  } while (Date.now() < end);
  throw Error('Deadline exceeded for ' + label);
}
async function fixture(paise) {
  const email = randomUUID() + '@example.test';
  const password = randomBytes(20).toString('hex');
  const id =
    sql(`WITH fixture AS (INSERT INTO users(email,full_name,password_hash) VALUES ('${email}','Drill','${hashSync(password, 8)}') RETURNING id)
 INSERT INTO wallets(user_id,balance) SELECT id,${paise} FROM fixture RETURNING id`);
  const login = await api('auth/login', { email, password });
  assert.equal(login.status, 200);
  return { id, access: login.body.accessToken };
}
const total = () => sql('SELECT coalesce(sum(balance),0) FROM wallets');
function verify(expected, sum) {
  const value =
    sql(`SELECT (SELECT count(*) FROM reconciliation_issues), (SELECT count(*) FROM transactions),
 (SELECT count(*) FROM ledger_entries),(SELECT count(*) FROM payment_outbox),
 (SELECT sum(balance) FROM wallets),(SELECT count(*) FROM wallets WHERE balance<0),
 (SELECT count(*) FROM payment_requests WHERE state='pending')`);
  assert.equal(value, [0, expected, 2 * expected, expected, sum, 0, 0].join('|'));
  console.log('SQL issues|transfers|entries|events|paise|negative|pending', value);
}
const receiver = () =>
  sql(
    "SELECT id FROM wallets JOIN (SELECT id AS owner FROM users WHERE full_name='Drill' ORDER BY created_at LIMIT 1) u ON u.owner=wallets.user_id"
  );
async function load() {
  const recipient = await fixture(0);
  let expected = Number(sql('SELECT count(*) FROM transactions'));
  for (const [mode, amount, success, failed] of [
    ['baseline', 1000, 0, 0],
    ['parallel', 1000, 12, 0],
    ['retry', 1000, 1, 0],
    ['spend', 1000, 1, 5],
    ['policy', 1000, 20, 2],
  ]) {
    const sender = await fixture(amount);
    const sum = total();
    const summary = invoke(['run', '--rm', '--no-deps', '-T', 'load'], undefined, {
      CASE: mode,
      ACCESS: sender.access,
      DEST: recipient.id,
    });
    console.log(summary);
    const states =
      sql(`SELECT count(*) FILTER(WHERE state='completed'),count(*) FILTER(WHERE state='failed'),
 count(*) FILTER(WHERE failure_code='risk'),count(*) FILTER(WHERE failure_code='insufficient') FROM payment_requests WHERE source_wallet_id='${sender.id}'`);
    assert.equal(
      states,
      [success, failed, mode === 'policy' ? 2 : 0, mode === 'spend' ? 5 : 0].join('|')
    );
    if (mode === 'policy')
      assert.equal(
        sql(
          "SELECT count(*) FROM fraud_decisions WHERE rule='frequency' AND source_wallet_id='" +
            sender.id +
            "'"
        ),
        '2'
      );
    expected += success;
    verify(expected, sum);
  }
}
async function settled() {
  await poll(
    'durable receipts',
    async () =>
      sql(
        'SELECT (SELECT count(*) FROM notifications)=(SELECT count(*) FROM transactions) AND NOT EXISTS(SELECT FROM payment_outbox WHERE published_at IS NULL) AND NOT EXISTS(SELECT FROM notification_dead_letters)'
      ) === 't'
  );
}
async function recovery() {
  await settled();
  const consumer = () =>
    invoke(['exec', '-T', 'notifications', 'cat', '/proc/1/stat']).split(' ')[21];
  const started = consumer();
  assert.ok(started);
  const before = Number(sql('SELECT count(*) FROM transactions'));
  const sender = await fixture(1000);
  const sum = total();
  const dest = receiver();
  const intent = { idempotencyKey: randomUUID(), toWalletId: dest, amountPaise: 25 };
  const pay = () => api('transfers', intent, sender.access);
  const stop = service => invoke(['stop', '-t', '36', service]);
  const start = service => invoke(['up', '-d', '--no-deps', '--no-build', service]);
  try {
    stop('postgres');
    const unavailable = await pay();
    assert.ok(unavailable.status >= 500);
    console.log('Database offline HTTP', unavailable.status);
  } finally {
    start('postgres');
  }
  await poll('PostgreSQL reconnect', async () => {
    try {
      return (await api('wallet', undefined, sender.access)).status === 200;
    } catch {
      return false;
    }
  });
  verify(before, sum);
  try {
    stop('kafka');
    assert.equal((await pay()).status, 201);
    await poll(
      'unconfirmed publish',
      async () =>
        sql('SELECT count(*) FROM payment_outbox WHERE published_at IS NULL AND attempts>0') === '1'
    );
    verify(before + 1, sum);
    console.log('Completion queued during broker outage');
  } finally {
    start('kafka');
  }
  await settled();
  assert.equal(consumer(), started, 'Consumer container restarted');
  assert.equal((await pay()).status, 201);
  verify(before + 1, sum);
  console.log('Consumer recovered in place and replay reconciled');
}
try {
  assert.ok(!process.env.DOCKER_HOST, 'Do not override the Docker endpoint');
  const endpoint = JSON.parse(
    execFileSync('docker', ['context', 'inspect'], { encoding: 'utf8' })
  )[0].Endpoints.docker.Host;
  assert.match(endpoint, /^(unix:\/\/\/|npipe:\/\/\/\/\.\/pipe\/)/, 'Local Docker only');
  assert.equal(invoke(['exec', '-T', 'postgres', 'printenv', 'PAYFLOW_DISPOSABLE']), project);
  assert.equal(sql("SELECT current_database()='payflow' AND current_user='provisioner'"), 't');
  assert.equal(
    sql(
      "SELECT count(*) FROM users WHERE (full_name<>'Drill' OR email NOT LIKE '%@example.test') AND id NOT IN (SELECT user_id FROM wallets JOIN treasury ON id=wallet_id)"
    ),
    '0',
    'Only rehearsal fixtures allowed'
  );
  const mode = process.argv[2];
  if (mode === 'lab') await lab({ api, fixture, invoke, sql, settled, poll, compose });
  else if (mode === 'inspect')
    await (await import('./lab-browser.mjs')).inspectLab({ api, sql, invoke });
  else if (mode === 'load') await load();
  else if (mode === 'recovery') await recovery();
  else throw Error('Expected lab, inspect, load or recovery');
  await settled();
  console.log('All publications and receipts accounted for');
} catch (error) {
  console.error(
    error instanceof assert.AssertionError ? error.message : error.message.split('\n')[0]
  );
  process.exitCode = 1;
}
