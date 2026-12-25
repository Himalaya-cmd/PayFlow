import { it, expect, afterEach } from 'vitest';
import { security } from '../src/shared/config/security.js';
import { query } from '../src/shared/database/index.js';
import { funded, send, checkState } from './transfer-fixtures.js';

const defaults = { ...security.fraud };
afterEach(() => {
  Object.assign(security.fraud, defaults);
});

async function audit(source: string) {
  return (
    await query(
      `SELECT rule,prior_payments,prior_failures,prior_paise,policy,state
    FROM fraud_decisions JOIN payment_requests USING(source_wallet_id,idempotency_key)
    WHERE source_wallet_id=$1 ORDER BY evaluated_at`,
      [source]
    )
  ).rows;
}
it.each(['frequency', 'velocity'])(
  'serializes distinct keys for %s and preserves both terminal decisions',
  async rule => {
    const a = await funded(100),
      b = await funded(0);
    if (rule === 'frequency') security.fraud.maxPayments = 2;
    else security.fraud.velocityPaise = 20;
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => send(a, b, 10, 'intent' + i))
    );
    expect(results.map(r => r.status).sort()).toEqual([201, 201, 422, 422, 422, 422]);
    const rows = await audit(a.id);
    expect(rows.filter(r => r.rule === rule)).toHaveLength(4);
    for (const row of rows.filter(r => r.rule === rule)) {
      expect(row).toMatchObject({
        prior_payments: 2,
        prior_paise: '20',
        state: 'failed',
        policy: security.fraud,
      });
    }
    Object.assign(security.fraud, defaults);
    for (const [i, result] of results.entries()) {
      const retry = await send(a, b, 10, 'intent' + i).expect(result.status);
      expect(retry.body).toEqual(result.body);
    }
    await send(a, b, 11, 'intent1').expect(409);
    expect(await audit(a.id)).toEqual(rows);
    await checkState(a, b, 80, 20, 2);
    expect(
      (
        await query(
          'SELECT FROM payment_outbox JOIN transactions t ON t.id=aggregate_id WHERE source_wallet_id=$1',
          [a.id]
        )
      ).rowCount
    ).toBe(2);
  }
);

it('counts durable failures once per key and blocks rapid repeat spending', async () => {
  const a = await funded(10),
    b = await funded(0);
  security.fraud.maxFailures = 2;
  for (const key of ['a', 'a', 'b']) await send(a, b, 11, key).expect(422);
  const blocked = await send(a, b, 1, 'valid').expect(422);
  expect(blocked.body.error.code).toBe('PAYMENT_BLOCKED');
  expect(await audit(a.id)).toMatchObject([
    { rule: 'allow' },
    { rule: 'allow' },
    { rule: 'failures', prior_failures: 2 },
  ]);
  await checkState(a, b, 10, 0, 0);
});

it('rejects large payments without leaking thresholds and protects the decision history', async () => {
  const a = await funded(50),
    b = await funded(0);
  security.fraud.largePaise = 21;
  const res = await send(a, b, 22).expect(422);
  expect(res.body.error).toEqual({
    code: 'PAYMENT_BLOCKED',
    message: 'Payment declined by policy',
  });
  expect(await audit(a.id)).toMatchObject([{ rule: 'large' }]);
  await expect(
    query("UPDATE fraud_decisions SET rule='allow' WHERE source_wallet_id=$1", [a.id])
  ).rejects.toMatchObject({ code: '23514' });
  await send(a, b, 21, 'boundary').expect(201);
  await checkState(a, b, 29, 21, 1);
});

it('rolls back the policy audit with the posting, then admits exactly one retry', async () => {
  const a = await funded(60),
    b = await funded(0);
  await query('ALTER TABLE ledger_entries ADD CONSTRAINT fail_fraud_probe CHECK (false) NOT VALID');
  try {
    await send(a, b, 5).expect(500);
    expect(await audit(a.id)).toEqual([]);
    await checkState(a, b, 60, 0, 0);
  } finally {
    await query('ALTER TABLE ledger_entries DROP CONSTRAINT fail_fraud_probe');
  }
  await send(a, b, 5).expect(201);
  expect(await audit(a.id)).toMatchObject([{ rule: 'allow', prior_payments: 0 }]);
  await checkState(a, b, 55, 5, 1);
});
