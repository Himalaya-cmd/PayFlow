import { readFile, readdir } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { it, expect } from 'vitest';
import { query, withTransaction, withSavepoint } from '../src/shared/database/index.js';
import { checkState, funded, send } from './transfer-fixtures.js';

const addTransaction = `INSERT INTO transactions
  (id,source_wallet_id,destination_wallet_id,amount,type,status,idempotency_key)
  VALUES ($1,$2,$3,$4,'transfer','completed',$5)`;
const addEntry = `INSERT INTO ledger_entries(transaction_id,wallet_id,entry_type,amount,balance_after)
  VALUES ($1,$2,$3,$4,$5)`;

it.each([
  'missing both',
  'missing credit',
  'wrong debit',
  'wrong credit',
  'wrong amount',
  'negative snapshot',
  'duplicate debit',
  'extra credit',
  'self',
  'overflow',
  'credit before zero',
  'debit before overflow',
])('rejects direct SQL with %s and commits no financial rows', async problem => {
  const a = await funded(20);
  const b = await funded(0);
  const id = randomUUID();
  await expect(
    withTransaction(async client => {
      await client.query(addTransaction, [
        id,
        a.id,
        problem === 'self' ? a.id : b.id,
        problem === 'overflow' ? '9007199254740992' : 10,
        'probe',
      ]);
      if (problem === 'missing both') return;
      const debit = [
        id,
        problem === 'wrong debit' ? b.id : a.id,
        'debit',
        10,
        problem === 'negative snapshot'
          ? -1
          : problem === 'debit before overflow'
            ? Number.MAX_SAFE_INTEGER
            : 10,
      ];
      await client.query(addEntry, debit);
      if (problem === 'missing credit') return;
      if (problem === 'duplicate debit') await client.query(addEntry, debit);
      const credit = [
        id,
        problem === 'wrong credit' ? a.id : b.id,
        'credit',
        problem === 'wrong amount' ? 9 : 10,
        problem === 'credit before zero' ? 0 : 10,
      ];
      await client.query(addEntry, credit);
      if (problem === 'extra credit') await client.query(addEntry, credit);
    })
  ).rejects.toMatchObject({
    code: ['duplicate debit', 'extra credit'].includes(problem) ? '23505' : '23514',
  });
  await checkState(a, b, 20, 0, 0);
});

it('preserves committed snapshots and rejects changes to completed payment terms', async () => {
  const a = await funded(50);
  const b = await funded(5);
  const payment = await send(a, b, 20).expect(201);
  const id = payment.body.transactionId;
  await expect(query(addEntry, [id, b.id, 'credit', 20, 25])).rejects.toMatchObject({
    code: '23505',
  });
  await expect(
    query('UPDATE ledger_entries SET amount=1 WHERE transaction_id=$1', [id])
  ).rejects.toThrow(/immutable/);
  await expect(query('DELETE FROM ledger_entries WHERE transaction_id=$1', [id])).rejects.toThrow(
    /immutable/
  );
  await expect(
    query("UPDATE transactions SET status='pending' WHERE id=$1", [id])
  ).rejects.toMatchObject({ code: '23514' });
  await expect(
    query('UPDATE wallets SET balance=$1 WHERE id=$2', ['9007199254740992', b.id])
  ).rejects.toMatchObject({ code: '23514' });
  await checkState(a, b, 30, 25, 1);
  const snapshots = await query(
    'SELECT entry_type, balance_after FROM ledger_entries WHERE transaction_id=$1 ORDER BY entry_type',
    [id]
  );
  expect(snapshots.rows).toEqual([
    { entry_type: 'credit', balance_after: '25' },
    { entry_type: 'debit', balance_after: '30' },
  ]);
});

it('provisions legacy wallets once, preserves balances and refuses inconsistent historical transfers', async () => {
  const files = (await readdir('migrations')).filter(file => /^V00[1-8]__/.test(file)).sort();
  const sql = await Promise.all(files.map(file => readFile('migrations/' + file, 'utf8')));
  await withTransaction(async client => {
    await client.query('CREATE SCHEMA legacy');
    await client.query('SET LOCAL search_path TO legacy');
    for (const migration of sql.slice(0, 6)) await client.query(migration);
    await client.query(`INSERT INTO users(email, full_name, password_hash)
      VALUES ('first@example.org','First','unused'), ('second@example.org','Second','unused')`);
    await client.query(
      "INSERT INTO wallets(user_id,balance) SELECT id,77 FROM users WHERE full_name='First'"
    );
    await client.query(sql[6]!);
    const wallets = await client.query('SELECT id,balance FROM wallets ORDER BY balance DESC');
    expect(wallets.rows.map(w => w.balance)).toEqual(['77', '0']);
    await client.query(addTransaction, [
      randomUUID(),
      wallets.rows[0].id,
      wallets.rows[1].id,
      10,
      'legacy',
    ]);
    await expect(withSavepoint(client, 'audit', tx => tx.query(sql[7]!))).rejects.toMatchObject({
      code: '23514',
    });
    expect((await client.query('SELECT amount FROM transactions')).rows).toEqual([
      { amount: '10' },
    ]);
    expect(
      (await client.query('SELECT id,balance FROM wallets ORDER BY balance DESC')).rows
    ).toEqual(wallets.rows);
  });
});
