import { randomUUID } from 'node:crypto';
import { expect, it } from 'vitest';
import request from 'supertest';
import { getPool, query } from '../src/shared/database/index.js';
import { app, path, funded, send, checkState } from './transfer-fixtures.js';

it('replays the immutable debit even while a newer payment holds wallet locks', async () => {
  const a = await funded(50),
    b = await funded(0);
  const receipt = await send(a, b, 10).expect(201);
  await send(a, b, 15, 'later').expect(201);
  const gate = await getPool().connect();
  try {
    await gate.query('BEGIN');
    await gate.query('SELECT id FROM wallets WHERE id=$1 FOR UPDATE', [a.id]);
    expect((await send(a, b, 10).expect(201)).body).toEqual(receipt.body);
    await send(a, b, 11).expect(409);
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
  }
  await checkState(a, b, 25, 25, 2);
});

it('rejects invalid payments without changing financial state', async () => {
  const a = await funded(100);
  const b = await funded(0);
  const foreign = await funded(30, 'USD');
  await send(a, { ...a, id: a.id.toUpperCase() }, 10, 'self').expect(422);
  await send(a, { ...b, id: randomUUID() }, 10, 'missing').expect(404);
  await send(a, foreign, 10, 'currency').expect(422);
  await send(a, b, 101, 'funds').expect(422);
  for (const invalid of [0, -1, 1.25, Number.MAX_SAFE_INTEGER + 1]) {
    await send(a, b, invalid).expect(400);
  }
  await checkState(a, b, 100, 0, 0);
  await checkState(a, foreign, 100, 30, 0);
  await send(a, b, 100, 'funds').expect(409);
  // Malformed requests never reserve the default key.
  await send(a, b, 100).expect(201);
  await checkState(a, b, 0, 100, 1);
});

it('takes the source from authentication even if the body names a different wallet', async () => {
  const a = await funded(20);
  const b = await funded(10);
  const other = await funded(300);
  await request(app)
    .post(path)
    .auth(a.token, { type: 'bearer' })
    .send({
      fromWalletId: other.id,
      toWalletId: b.id,
      amountPaise: 10,
      idempotencyKey: 'source',
    })
    .expect(201);
  await checkState(a, b, 10, 20, 1);
  expect((await query('SELECT balance FROM wallets WHERE id=$1', [other.id])).rows[0].balance).toBe(
    '300'
  );
});

it('rejects credit overflow and accepts the exact upper boundary', async () => {
  const a = await funded(10);
  const b = await funded(Number.MAX_SAFE_INTEGER - 1);
  await send(a, b, 2, 'overflow').expect(422);
  await checkState(a, b, 10, Number.MAX_SAFE_INTEGER - 1, 0);
  await send(a, b, 1).expect(201);
  await checkState(a, b, 9, Number.MAX_SAFE_INTEGER, 1);
});

it.each(['credit update', 'credit entry'])(
  'rolls back both wallets and ledger on forced %s failure',
  async stage => {
    const a = await funded(100);
    const b = await funded(1);
    const update = stage === 'credit update';
    await query(
      update
        ? 'ALTER TABLE wallets ADD CONSTRAINT fail_credit CHECK (balance <= 1 OR balance >= 90) NOT VALID'
        : "ALTER TABLE ledger_entries ADD CONSTRAINT fail_credit CHECK (entry_type <> 'credit') NOT VALID"
    );
    try {
      await send(a, b, 10).expect(500);
      const pending = await query(
        'SELECT state,transaction_id FROM payment_requests WHERE source_wallet_id=$1',
        [a.id]
      );
      expect(pending.rows).toEqual([{ state: 'pending', transaction_id: null }]);
      await checkState(a, b, 100, 1, 0);
    } finally {
      await query(
        update
          ? 'ALTER TABLE wallets DROP CONSTRAINT fail_credit'
          : 'ALTER TABLE ledger_entries DROP CONSTRAINT fail_credit'
      );
    }
    await send(a, b, 10).expect(201);
    await checkState(a, b, 90, 11, 1);
  }
);

it('serializes competing spends and conserves all paise', async () => {
  const a = await funded(100);
  const b = await funded(0);
  const responses = await Promise.all(
    Array.from({ length: 8 }, (_, i) => send(a, b, 30, 'spend-' + i))
  );
  expect(responses.map(r => r.status).sort()).toEqual([201, 201, 201, 422, 422, 422, 422, 422]);
  await checkState(a, b, 10, 90, 3);
  const snapshots = await query(
    'SELECT balance_after FROM ledger_entries WHERE wallet_id=$1 ORDER BY balance_after',
    [a.id]
  );
  expect(snapshots.rows.map(r => r.balance_after)).toEqual(['10', '40', '70']);
});

it('orders opposite-direction locks and scopes the same key to each sender', async () => {
  const a = await funded(100);
  const b = await funded(200);
  const results = await Promise.all([send(a, b, 20), send(b, a, 40)]);
  expect(results.map(r => r.status)).toEqual([201, 201]);
  expect(results[0].body.transactionId).not.toBe(results[1].body.transactionId);
  await checkState(a, b, 120, 180, 2);
});

it('queues concurrent identical requests and replays the original snapshot after later spending', async () => {
  const a = await funded(100);
  const b = await funded(50);
  const gate = await getPool().connect();
  await gate.query('BEGIN');
  let pending;
  try {
    await gate.query('SELECT id FROM wallets WHERE id=$1 FOR NO KEY UPDATE', [a.id]);
    pending = Promise.all(
      Array.from({ length: 4 }, () => send(a, b, 75, 'same', ' lunch ').then(result => result))
    );
    // Wait for all four sessions to reach the database before releasing the gate.
    await expect
      .poll(
        async () => {
          const locks = await query(`SELECT count(*)::int AS waiting FROM pg_stat_activity
        WHERE datname=current_database() AND wait_event_type='Lock' AND query LIKE '%ORDER BY id FOR UPDATE%'`);
          return locks.rows[0].waiting;
        },
        { timeout: 7000, interval: 50 }
      )
      .toBe(4);
  } finally {
    await gate.query('ROLLBACK');
    gate.release();
  }
  const results = await pending;
  expect(results.map(r => r.status)).toEqual([201, 201, 201, 201]);
  for (const response of results) expect(response.body).toEqual(results[0].body);
  expect(results[0].body.fromWallet).toMatchObject({
    balanceBeforePaise: 100,
    balanceAfterPaise: 25,
  });
  expect(results[0].body.toWallet).toEqual({ id: b.id });
  await checkState(a, b, 25, 125, 1);
  await send(a, b, 10, 'later').expect(201);
  const replay = await send(a, { ...b, id: b.id.toUpperCase() }, 75, ' same ', 'lunch').expect(201);
  expect(replay.body).toEqual(results[0].body);
  await send(a, b, 75, 'same', 'different').expect(409);
  await send(a, { ...b, id: randomUUID() }, 75, 'same', 'lunch').expect(409);
  await checkState(a, b, 15, 135, 2);
});

it('commits one winner for conflicting concurrent requests', async () => {
  const a = await funded(100);
  const b = await funded(0);
  const results = await Promise.all([send(a, b, 10), send(a, b, 20)]);
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const amount = results[0].status === 201 ? 10 : 20;
  await checkState(a, b, 100 - amount, amount, 1);
});
