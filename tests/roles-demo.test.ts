import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { promisify } from 'node:util';
import { it, expect } from 'vitest';
import { getPool, query } from '../src/shared/database/index.js';
import { createUser } from '../src/modules/auth/repositories/user.repository.js';
import { createWallet } from '../src/modules/wallets/repositories/wallet.repository.js';
import { openSession } from '../src/modules/auth/repositories/session.repository.js';
import { funded, send } from './transfer-fixtures.js';

it('allows ordinary runtime DML while denying destructive schema and financial operations', async () => {
  const a = await funded(100),
    b = await funded(0);
  await send(a, b, 10).expect(201);
  const client = await getPool().connect();
  // All roles and grants disappear on ROLLBACK. Use unique cluster-wide names.
  const suffix = randomUUID().replaceAll('-', '');
  const ddl = async (file: string) =>
    (await readFile('ops/' + file + '.sql', 'utf8')).replace(
      /payflow_(api|outbox|notify|merchant|reconcile|migrator|review)/g,
      '$1_' + suffix
    );
  async function denied(sql: string) {
    await client.query('SAVEPOINT privilege_probe');
    await expect(client.query(sql)).rejects.toMatchObject({ code: '42501' });
    await client.query('ROLLBACK TO privilege_probe');
  }
  try {
    await client.query('BEGIN');
    await client.query(await ddl('create-roles'));
    // Simulate a V017 installation before reapplying the current runtime grants.
    await client.query('GRANT SELECT, INSERT ON merchants TO api_' + suffix);
    await client.query(await ddl('grants'));
    await client.query('SET LOCAL ROLE migrator_' + suffix);
    await client.query('CREATE TABLE migration_probe(id INT)');
    await client.query('SET LOCAL ROLE api_' + suffix);
    const user = await createUser(client, {
      email: randomUUID() + '@example.org',
      passwordHash: 'unused',
      fullName: 'Account',
    });
    await createWallet(client, { userId: user.id });
    await openSession(client, user.id, 0);
    await client.query('SELECT id FROM wallets FOR UPDATE');
    await client.query('SELECT rule FROM fraud_decisions');
    await client.query(
      "INSERT INTO merchants(owner_id,wallet_id,name) SELECT $1,id,'Books' FROM wallets WHERE user_id=$1 RETURNING id,name",
      [user.id]
    );
    await client.query('SELECT FROM merchants WHERE wallet_id=$1', [a.id]);
    await denied('SELECT signing_key FROM merchants');
    await denied("INSERT INTO merchants(signing_key) VALUES('forbidden')");
    await client.query('SELECT event_id,aggregate_id,amount_paise FROM payment_outbox');
    for (const sql of [
      'TRUNCATE ledger_entries',
      'TRUNCATE transactions CASCADE',
      'DROP TABLE payment_requests CASCADE',
      'ALTER TABLE wallets DISABLE TRIGGER ALL',
      'DELETE FROM ledger_entries',
      'UPDATE ledger_entries SET amount=1',
      'CREATE TABLE forbidden(id INT)',
      'DELETE FROM fraud_decisions',
      'UPDATE payment_outbox SET published_at=now()',
      'INSERT INTO wallets(user_id,balance) SELECT id,100 FROM users',
    ])
      await denied(sql);
    await denied('INSERT INTO operators(user_id) SELECT id FROM users');
    await denied('SELECT * FROM review_payments');
    await client.query('SET LOCAL ROLE review_' + suffix);
    await client.query('SELECT * FROM review_payments');
    for (const sql of [
      'UPDATE wallets SET balance=0',
      'SELECT * FROM users',
      'SELECT * FROM merchants',
      'INSERT INTO operators(user_id) VALUES(gen_random_uuid())',
      'DELETE FROM operator_audit',
    ])
      await denied(sql);
    await client.query('SET LOCAL ROLE outbox_' + suffix);
    await client.query('UPDATE payment_outbox SET attempts=attempts+1,lease_id=gen_random_uuid()');
    await denied('SELECT signing_key FROM merchants');
    await denied('SELECT reconcile_now()');
    await denied('INSERT INTO notifications DEFAULT VALUES');
    await client.query('SET LOCAL ROLE merchant_' + suffix);
    await client.query('SELECT id,signing_key FROM merchants LIMIT 0');
    await client.query('UPDATE merchant_deliveries SET attempts=attempts+1 WHERE false');
    await denied('UPDATE payment_outbox SET attempts=attempts+1');
    await denied('SELECT balance FROM wallets');
    await denied('SELECT reconcile_now()');
    await client.query('SET LOCAL ROLE reconcile_' + suffix);
    expect((await client.query('SELECT reconcile_now() issues')).rows[0].issues).toBe('0');
    await denied('SELECT signing_key FROM merchants');
    await denied('INSERT INTO notifications DEFAULT VALUES');
    await denied('SELECT balance FROM wallets');
    await client.query('SET LOCAL ROLE notify_' + suffix);
    await denied('SELECT signing_key FROM merchants');
    await denied('UPDATE payment_outbox SET attempts=attempts+1');
    await denied('SELECT reconcile_now()');
    await client.query(`INSERT INTO notifications(event_id,user_id) SELECT o.event_id,w.user_id FROM payment_outbox o
      JOIN payment_requests p ON p.transaction_id=o.aggregate_id JOIN wallets w ON w.id=p.destination_wallet_id`);
    for (const sql of [
      'SELECT password_hash FROM users',
      'SELECT digest FROM session_refresh',
      'SELECT balance FROM wallets',
      'UPDATE wallets SET balance=0',
      'TRUNCATE ledger_entries',
      'DROP TABLE users CASCADE',
      'DELETE FROM notifications',
    ])
      await denied(sql);
  } finally {
    await client.query('ROLLBACK');
    client.release();
  }
});

it('provisions only a new local demo opening and refuses production, missing opt-in and duplicate funding', async () => {
  const password = randomUUID();
  const env = {
    ...process.env,
    NODE_ENV: 'development',
    PAYFLOW_DEMO: 'allow',
    DEMO_PASSWORD: password,
  };
  if (!/^payflow_test_[a-f0-9]{32}$/.test(process.env['DB_NAME'] ?? ''))
    throw Error('unexpected test DB');
  const run = (amount: string, overrides: Record<string, string> = {}) =>
    promisify(execFile)(
      process.execPath,
      ['--import', 'tsx', 'src/cli/demo.ts', 'sender', amount],
      { env: { ...env, ...overrides }, timeout: 15000 }
    );
  await expect(run('50', { NODE_ENV: 'production' })).rejects.toMatchObject({ code: 1 });
  await expect(run('50', { PAYFLOW_DEMO: '' })).rejects.toMatchObject({ code: 1 });
  await expect(run('5.2')).rejects.toMatchObject({ code: 1 });
  const created = await run('500');
  expect(created.stdout + created.stderr).not.toContain(password);
  await expect(run('700')).rejects.toMatchObject({ code: 1 });
  const rows =
    await query(`SELECT w.balance,o.amount FROM wallets w JOIN wallet_openings o ON o.wallet_id=w.id
    JOIN users u ON u.id=w.user_id WHERE email='sender@example.test'`);
  expect(rows.rows).toEqual([{ balance: '500', amount: '500' }]);
  expect((await query('SELECT * FROM reconciliation_issues')).rows).toEqual([]);
});
