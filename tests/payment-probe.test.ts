import { randomUUID } from 'node:crypto';
import { expect, it, vi } from 'vitest';
import { getPool, query } from '../src/shared/database/index.js';
import { funded, send, checkState, type Actor } from './transfer-fixtures.js';

async function records(sender: Actor) {
  return (
    await query(
      'SELECT state,transaction_id,failure_code,available FROM payment_requests WHERE source_wallet_id=$1',
      [sender.id]
    )
  ).rows;
}

it('resumes an admitted payment after losing the first execution attempt', async () => {
  const a = await funded(100);
  const b = await funded(0);
  // Force a serialization error after the real debit.
  await query(`CREATE FUNCTION interrupt_credit() RETURNS trigger LANGUAGE plpgsql AS $probe$
    BEGIN
      IF NEW.entry_type='credit' THEN
        RAISE EXCEPTION 'serialization failure' USING ERRCODE='40001';
      END IF;
      RETURN NEW;
    END;
    $probe$;
    CREATE TRIGGER interrupted BEFORE INSERT ON ledger_entries
      FOR EACH ROW EXECUTE FUNCTION interrupt_credit();`);
  try {
    const failed = await send(a, b, 10).expect(503);
    expect(failed.body.error.code).toBe('PAYMENT_RETRY_REQUIRED');
  } finally {
    await query('DROP TRIGGER interrupted ON ledger_entries');
  }
  expect(await records(a)).toMatchObject([{ state: 'pending', transaction_id: null }]);
  await checkState(a, b, 100, 0, 0);
  await send(a, b, 11).expect(409);
  const retries = await Promise.all(Array.from({ length: 5 }, () => send(a, b, 10)));
  expect(retries.map(r => r.status)).toEqual([201, 201, 201, 201, 201]);
  for (const res of retries) expect(res.body).toEqual(retries[0].body);
  expect(
    (await query('SELECT aggregate_id,amount_paise,published_at FROM payment_outbox')).rows
  ).toEqual([
    { aggregate_id: retries[0].body.transactionId, amount_paise: '10', published_at: null },
  ]);
  await checkState(a, b, 90, 10, 1);
});

it('replays a committed payment when the COMMIT acknowledgement is lost', async () => {
  const a = await funded(100);
  const b = await funded(0);
  // Send the actual COMMIT to PostgreSQL, then lose its result at the driver boundary.
  const pool = getPool();
  let lost = false;
  const seen = new WeakSet();
  const attach = (client: import('pg').PoolClient) => {
    if (seen.has(client)) return;
    seen.add(client);
    const original = client.query.bind(client);
    const spy = vi.spyOn(client, 'query');
    spy.mockImplementation((...args: unknown[]) => {
      if (!lost && args[0] === 'COMMIT') {
        spy.mockRestore();
        return original('COMMIT').then(() => {
          lost = true;
          throw Object.assign(new Error('Acknowledgement lost'), { code: 'ECONNRESET' });
        });
      }
      return Reflect.apply(original, client, args);
    });
  };
  // Pool.query also checks out a client for admission. Only intercept explicit transactions.
  pool.on('acquire', attach);
  try {
    await send(a, b, 25).expect(503);
  } finally {
    pool.off('acquire', attach);
    vi.restoreAllMocks();
  }
  expect(lost).toBe(true);
  const rows = await records(a);
  expect(rows).toMatchObject([{ state: 'completed', transaction_id: expect.any(String) }]);
  await checkState(a, b, 75, 25, 1);
  const retry = await send(a, b, 25).expect(201);
  expect(retry.body.transactionId).toBe(rows[0].transaction_id);
  await checkState(a, b, 75, 25, 1);
});

it('persists insufficient funds across later funding and concurrent replays', async () => {
  const a = await funded(5);
  const b = await funded(100);
  const first = await send(a, b, 20).expect(422);
  await send(b, a, 50).expect(201);
  const responses = await Promise.all([send(a, b, 20), send(a, b, 20), send(a, b, 21)]);
  expect(responses.map(r => r.status)).toEqual([422, 422, 409]);
  expect(responses[0].body).toEqual(first.body);
  expect(responses[1].body).toEqual(first.body);
  expect(await records(a)).toEqual([
    { state: 'failed', failure_code: 'insufficient', available: '5', transaction_id: null },
  ]);
  await checkState(a, b, 55, 50, 1);
  await send(a, b, 20, 'new-decision').expect(201);
  await checkState(a, b, 35, 70, 2);
});

it('rejects invalid transitions, mismatched links, payload changes and removal in SQL', async () => {
  const a = await funded(10);
  const b = await funded(0);
  await query(
    `INSERT INTO payment_requests(source_wallet_id,idempotency_key,destination_wallet_id,amount)
    VALUES ($1,'payment',$2,2)`,
    [a.id, b.id]
  );
  const change = (set: string) =>
    query('UPDATE payment_requests SET ' + set + ' WHERE source_wallet_id=$1', [a.id]);
  const denied = { code: '23514' };
  await expect(change("state='pending'")).rejects.toMatchObject(denied);
  await expect(change("amount=3,state='failed',failure_code='self'")).rejects.toMatchObject(denied);
  await expect(change("state='completed'")).rejects.toMatchObject(denied);
  const result = await send(a, b, 2).expect(201);
  await expect(
    change("state='failed',failure_code='self',transaction_id=null")
  ).rejects.toMatchObject(denied);
  await send(b, a, 42, 'failed').expect(422);
  await expect(
    query(
      "UPDATE payment_requests SET state='pending',failure_code=null,available=null WHERE source_wallet_id=$1",
      [b.id]
    )
  ).rejects.toMatchObject(denied);
  await query(
    `INSERT INTO payment_requests(source_wallet_id,idempotency_key,destination_wallet_id,amount)
    VALUES ($1,'probe',$2,1)`,
    [b.id, a.id]
  );
  await expect(
    query(
      "UPDATE payment_requests SET state='completed',transaction_id=$1 WHERE source_wallet_id=$2 AND idempotency_key='probe'",
      [result.body.transactionId, b.id]
    )
  ).rejects.toMatchObject({ code: '23505' });
  await expect(
    query('DELETE FROM payment_requests WHERE source_wallet_id=$1', [a.id])
  ).rejects.toMatchObject(denied);
  await checkState(a, b, 8, 2, 1);
});

it('commits only one outcome when a conflicting retry races with a failed decision', async () => {
  const a = await funded(50);
  const b = await funded(1);
  const outcomes = await Promise.all([send(a, b, 60), send(a, b, 80)]);
  expect(outcomes.map(r => r.status).sort()).toEqual([409, 422]);
  expect(await records(a)).toMatchObject([{ state: 'failed', failure_code: 'insufficient' }]);
  await checkState(a, b, 50, 1, 0);
});

it('rejects completion against an unrelated historical transaction with no matching terms', async () => {
  const a = await funded(30);
  const b = await funded(0);
  await query(
    `INSERT INTO payment_requests(source_wallet_id,idempotency_key,destination_wallet_id,amount)
    VALUES ($1,'pending',$2,1)`,
    [a.id, b.id]
  );
  // Pending financial rows from older schemas cannot justify a successful receipt.
  const prior = await query(
    `INSERT INTO transactions(source_wallet_id,destination_wallet_id,amount,idempotency_key,type,status)
     VALUES ($1,$2,1,'other','transfer','pending') RETURNING id`,
    [a.id, b.id]
  );
  await expect(
    query(
      "UPDATE payment_requests SET state='completed',transaction_id=$1 WHERE source_wallet_id=$2",
      [prior.rows[0].id, a.id]
    )
  ).rejects.toMatchObject({ code: '23514' });
  expect(await records(a)).toMatchObject([{ state: 'pending', transaction_id: null }]);
  await send(a, b, 1, 'other').expect(409);
  expect((await query('SELECT id FROM ledger_entries WHERE wallet_id=$1', [a.id])).rowCount).toBe(
    0
  );
});

it('matches normalized descriptions and rejects altered terms before a second execution', async () => {
  const a = await funded(200);
  const b = await funded(0);
  const first = await send(a, b, 1, ' key ', ' coffee ').expect(201);
  const replay = await send(a, { ...b, id: b.id.toUpperCase() }, 1, 'key', 'coffee').expect(201);
  expect(replay.body).toEqual(first.body);
  await send(a, b, 1, 'key', 'Coffee').expect(409);
  await send(a, b, 2, 'key', 'coffee').expect(409);
  expect(await records(a)).toHaveLength(1);
  await checkState(a, b, 199, 1, 1);
});

it('rolls back a payment when the deferred commit check refuses completion', async () => {
  const a = await funded(100);
  const b = await funded(0);
  await query(`CREATE FUNCTION reject_final() RETURNS trigger LANGUAGE plpgsql AS $probe$
      BEGIN
        RAISE EXCEPTION 'Reject at commit' USING ERRCODE='40001';
      END;
      $probe$;
      CREATE CONSTRAINT TRIGGER fail_commit AFTER UPDATE ON payment_requests
        DEFERRABLE INITIALLY DEFERRED FOR EACH ROW EXECUTE FUNCTION reject_final()`);
  const before = await query('SELECT event_id FROM payment_outbox ORDER BY event_id');
  try {
    await send(a, b, 10).expect(503);
    expect((await query('SELECT event_id FROM payment_outbox ORDER BY event_id')).rows).toEqual(
      before.rows
    );
    expect(await records(a)).toMatchObject([{ state: 'pending', transaction_id: null }]);
    await checkState(a, b, 100, 0, 0);
  } finally {
    await query('DROP TRIGGER fail_commit ON payment_requests');
  }
  await send(a, b, 10).expect(201);
  await checkState(a, b, 90, 10, 1);
});

it('keeps the first rejection for self, currency, overflow and a missing recipient', async () => {
  const a = await funded(100);
  const b = await funded(0, 'USD');
  const full = await funded(Number.MAX_SAFE_INTEGER);
  const missing = { ...b, id: randomUUID() };
  for (const [target, key, status] of [
    [a, 'self', 422],
    [b, 'currency', 422],
    [full, 'overflow', 422],
    [missing, 'missing', 404],
  ] as const) {
    const first = await send(a, target, 1, key).expect(status);
    const second = await send(a, target, 1, key).expect(status);
    expect(second.body).toEqual(first.body);
    await send(a, target, 2, key).expect(409);
  }
  expect(await records(a)).toHaveLength(4);
  await checkState(a, b, 100, 0, 0);
  await checkState(a, full, 100, Number.MAX_SAFE_INTEGER, 0);
});

it('resumes durable admission through HTTP after reopening the database pool', async () => {
  const a = await funded(300);
  const b = await funded(13);
  const { admitPayment } =
    await import('../src/modules/transfers/repositories/payment.repository.js');
  const { closePool } = await import('../src/shared/database/index.js');
  const owner = await query<{ user_id: string }>('SELECT user_id FROM wallets WHERE id=$1', [a.id]);
  await admitPayment(owner.rows[0]!.user_id, {
    idempotencyKey: 'resume',
    toWalletId: b.id,
    amountPaise: 75,
    description: undefined,
  });
  await closePool();
  expect(await records(a)).toMatchObject([{ state: 'pending' }]);
  await send(a, b, 74, 'resume').expect(409);
  await checkState(a, b, 300, 13, 0);
  const success = await send(a, b, 75, 'resume').expect(201);
  await closePool();
  const replay = await send(a, b, 75, 'resume').expect(201);
  expect(replay.body).toEqual(success.body);
  await checkState(a, b, 225, 88, 1);
});
