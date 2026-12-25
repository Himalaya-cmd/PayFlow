import { it, expect } from 'vitest';
import { query, withTransaction } from '../src/shared/database/index.js';
import { funded, send, checkState } from './transfer-fixtures.js';

const audit = 'SELECT * FROM reconciliation_issues ORDER BY issue,record_id';

it('reconciles funded wallets and detects offsetting drift without repair', async () => {
  const a = await funded(125);
  const b = await funded(25);
  await send(a, b, 15).expect(201);
  await send(a, b, 15).expect(201);
  await send(b, a, 3).expect(201);
  await checkState(a, b, 113, 37, 2);
  expect((await query(audit)).rows).toEqual([]);
  await query(
    'UPDATE wallets SET balance=balance+CASE WHEN id=$1 THEN 1 ELSE -1 END WHERE id IN ($1,$2)',
    [a.id, b.id]
  );
  const result = await withTransaction(async client => {
    await client.query('SET TRANSACTION READ ONLY');
    return client.query(audit);
  });
  expect(result.rows).toHaveLength(2);
  expect(result.rows).toEqual(
    expect.arrayContaining([
      { issue: 'wallet_mismatch', record_id: a.id, expected_paise: '113', actual_paise: '114' },
      { issue: 'wallet_mismatch', record_id: b.id, expected_paise: '37', actual_paise: '36' },
    ])
  );
  expect((await query(audit)).rows).toEqual(result.rows);
  await checkState(a, b, 114, 36, 2);
  await expect(
    query('DELETE FROM wallet_openings WHERE wallet_id=$1', [a.id])
  ).rejects.toMatchObject({ code: '23514' });
  await expect(
    query('UPDATE wallet_openings SET amount=126 WHERE wallet_id=$1', [a.id])
  ).rejects.toThrow();
});

it('detects an incomplete pair before commit in a rollback-only fixture', async () => {
  const a = await funded(20);
  const b = await funded(0);
  await expect(
    withTransaction(async client => {
      const tx = await client.query(
        `INSERT INTO transactions(source_wallet_id,destination_wallet_id,amount,type,status,idempotency_key)
      VALUES ($1,$2,5,'transfer','completed','fixture') RETURNING id`,
        [a.id, b.id]
      );
      const id = tx.rows[0].id;
      await client.query(
        `INSERT INTO ledger_entries(transaction_id,wallet_id,entry_type,amount,balance_after)
      VALUES ($1,$2,'debit',5,15)`,
        [id, a.id]
      );
      const issues = await client.query(audit);
      expect(issues.rows).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ issue: 'ledger_mismatch', record_id: id }),
          expect.objectContaining({ issue: 'payment_mismatch', record_id: id }),
        ])
      );
      throw new Error('fixture reviewed');
    })
  ).rejects.toThrow('fixture reviewed');
  await checkState(a, b, 20, 0, 0);
});
