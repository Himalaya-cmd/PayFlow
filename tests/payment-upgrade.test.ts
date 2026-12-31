import { readFile, readdir } from 'node:fs/promises';
import { it, expect } from 'vitest';
import { withTransaction } from '../src/shared/database/index.js';

it('backfills an M2 pair, protects its key and reports unverified historical opening amounts', async () => {
  const files = (await readdir('migrations')).filter(name => /^V\d{3}__/.test(name)).sort();
  const sql = await Promise.all(files.map(file => readFile('migrations/' + file, 'utf8')));
  await withTransaction(async client => {
    await client.query('CREATE SCHEMA payment_upgrade');
    await client.query('SET LOCAL search_path TO payment_upgrade');
    for (const file of sql.slice(0, 8)) await client.query(file);
    await client.query(`INSERT INTO users(email,full_name,password_hash)
      VALUES ('u@example.org','A','unused'),('v@example.org','B','unused')`);
    const wallets = await client.query(
      'INSERT INTO wallets(user_id,balance) SELECT id,25 FROM users RETURNING id'
    );
    const a = wallets.rows[0].id;
    const b = wallets.rows[1].id;
    const tx = await client.query(
      `INSERT INTO transactions(source_wallet_id,destination_wallet_id,amount,idempotency_key,type,status)
      VALUES ($1,$2,10,'legacy','transfer','completed') RETURNING id`,
      [a, b]
    );
    const id = tx.rows[0].id;
    await client.query(
      `INSERT INTO ledger_entries(transaction_id,wallet_id,entry_type,amount,balance_after)
      VALUES ($1,$2,'debit',10,25),($1,$3,'credit',10,25)`,
      [id, a, b]
    );
    await client.query('SET CONSTRAINTS ALL IMMEDIATE');
    for (const file of sql.slice(8, 15)) await client.query(file);
    const before = await client.query('SELECT * FROM ledger_entries ORDER BY id');
    for (const file of sql.slice(15)) await client.query(file);
    expect((await client.query('SELECT * FROM ledger_entries ORDER BY id')).rows).toEqual(
      before.rows
    );
    expect((await client.query('SELECT event_id FROM payment_outbox')).rows).toEqual([]);
    const requests = await client.query(
      'SELECT state,transaction_id,idempotency_key FROM payment_requests'
    );
    expect(requests.rows).toEqual([
      { state: 'completed', transaction_id: id, idempotency_key: 'legacy' },
    ]);
    const audit = await client.query('SELECT issue FROM reconciliation_issues');
    expect(audit.rows).toEqual([{ issue: 'unknown_opening' }, { issue: 'unknown_opening' }]);
    expect(
      (
        await client.query(
          'SELECT balance FROM wallets WHERE id NOT IN (SELECT wallet_id FROM treasury)'
        )
      ).rows
    ).toEqual([{ balance: '25' }, { balance: '25' }]);
    expect((await client.query('SELECT amount FROM ledger_entries')).rows).toEqual([
      { amount: '10' },
      { amount: '10' },
    ]);
  });
});
