import { randomUUID } from 'node:crypto';
import { performance } from 'node:perf_hooks';
import { it, expect } from 'vitest';
import { funded, send, type Actor } from './transfer-fixtures.js';
import { query } from '../src/shared/database/index.js';

it('settles 100 distinct concurrent payments over 200 disjoint wallets and reconciles every pair', async () => {
  // Set up bounded batches outside the measured interval. Nothing shares a balance or a key.
  const pairs: { from: Actor; to: Actor; amount: number; key: string }[] = [];
  for (let i = 0; i < 100; i += 5) {
    pairs.push(
      ...(await Promise.all(
        Array.from({ length: 5 }, async (_, j) => ({
          from: await funded(500),
          to: await funded(0),
          amount: i + j + 1,
          key: randomUUID(),
        }))
      ))
    );
  }
  const total = async () =>
    (await query('SELECT sum(balance)::text total FROM wallets')).rows[0]?.['total'];
  const before = await total();
  const start = performance.now();
  const results = await Promise.all(
    pairs.map(async ({ from, to, key, amount }) => {
      const response = await send(from, to, amount, key).timeout({ deadline: 90000 });
      return {
        status: response.status,
        transactionId: response.body.transactionId,
        ms: performance.now() - start,
      };
    })
  );
  expect(results.map(r => r.status)).toEqual(Array(100).fill(201));
  const ids = results.map(r => r.transactionId);
  expect(new Set(ids).size).toBe(100);
  expect(await total()).toBe(before);
  const checked = await query(
    `WITH expected AS (
    SELECT * FROM unnest($1::uuid[],$2::uuid[],$3::uuid[],$4::bigint[],$5::text[])
      AS e(tx,src,dst,paise,key)
    )
    SELECT count(*)::int correct FROM expected e
    JOIN transactions t ON t.id=e.tx AND t.source_wallet_id=e.src AND t.destination_wallet_id=e.dst
      AND t.amount=e.paise AND t.status='completed' AND t.idempotency_key=e.key
    JOIN wallets s ON s.id=e.src AND s.balance=500-e.paise
    JOIN wallets d ON d.id=e.dst AND d.balance=e.paise
    JOIN ledger_entries debit ON debit.transaction_id=t.id AND debit.wallet_id=s.id
      AND debit.entry_type='debit' AND debit.amount=e.paise
    JOIN ledger_entries credit ON credit.transaction_id=t.id AND credit.wallet_id=d.id
      AND credit.entry_type='credit' AND credit.amount=e.paise
    JOIN payment_outbox o ON o.aggregate_id=t.id AND o.amount_paise=e.paise`,
    [
      ids,
      pairs.map(p => p.from.id),
      pairs.map(p => p.to.id),
      pairs.map(p => p.amount),
      pairs.map(p => p.key),
    ]
  );
  expect(checked.rows[0]?.['correct']).toBe(100);
  expect((await query('SELECT count(*)::int AS entries FROM ledger_entries')).rows).toEqual([
    { entries: 200 },
  ]);
  expect((await query('SELECT reconcile_now() AS issues')).rows).toEqual([{ issues: '0' }]);
  const sorted = results.map(r => r.ms).sort((a, b) => a - b);
  console.info('Independent burst', {
    accepted: results.length,
    matches: checked.rows[0]?.['correct'],
    totalPaise: before,
    p50: sorted[49],
    p95: sorted[94],
    p99: sorted[98],
    elapsedMs: sorted[99],
  });
}, 180000);
