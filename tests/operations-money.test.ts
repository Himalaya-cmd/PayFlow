import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { it, expect, afterEach } from 'vitest';
import { app, funded, send, type Actor } from './transfer-fixtures.js';
import { query } from '../src/shared/database/index.js';
import { sign } from '../src/modules/operations/provider.js';

const root = '/api/v1/operations';
const top = (a: Actor, scenario = 'success', idempotencyKey = randomUUID()) =>
  request(app)
    .post(root + '/topups')
    .auth(a.token, { type: 'bearer' })
    .send({ scenario, idempotencyKey, amountPaise: 100 });
const hook = (d: ReturnType<typeof sign>) =>
  request(app)
    .post('/api/v1/provider/events')
    .set('Content-Type', 'application/json')
    .set('PayFlow-Timestamp', d.timestamp)
    .set('PayFlow-Signature', d.signature)
    .send(d.body.toString());
const refund = (a: Actor, id: string, amountPaise?: number, idempotencyKey = randomUUID()) =>
  request(app)
    .post(root + '/payments/' + id + '/returns')
    .auth(a.token, { type: 'bearer' })
    .send({ kind: amountPaise === undefined ? 'reversal' : 'refund', amountPaise, idempotencyKey });
afterEach(async () => {
  expect((await query('SELECT * FROM reconciliation_issues')).rows).toEqual([]);
  expect(
    (
      await query(
        `SELECT sum(balance)=sum(amount) conserved FROM wallets JOIN wallet_openings ON id=wallet_id`
      )
    ).rows[0]
  ).toEqual({ conserved: true });
  expect(
    (
      await query(
        'SELECT count(*)=(SELECT count(*)*2 FROM payment_outbox) paired FROM ledger_entries'
      )
    ).rows[0]
  ).toEqual({ paired: true });
});

it('debits a finite reserve once and persists provider rejection and exact retries', async () => {
  const a = await funded(0),
    key = randomUUID();
  const results = await Promise.all(
    Array.from({ length: 5 }, () => top(a, 'duplicate', key).expect(201))
  );
  expect(new Set(results.map(r => r.body.transactionId)).size).toBe(1);
  expect(results[0]!.body.status).toBe('completed');
  await top(a, 'failure', key).expect(409);
  expect((await top(a, 'failure').expect(201)).body.status).toBe('failed');
  const reserve = (await query('SELECT id,balance FROM wallets JOIN treasury ON id=wallet_id'))
    .rows[0]!;
  expect(reserve['balance']).toBe('999999900');
  await send(a, { id: String(reserve['id']), token: '' }, 1).expect(404);
  await expect(query('UPDATE funding_intents SET amount=1')).rejects.toMatchObject({
    code: '23514',
  });
});
it('requires exact signed bytes, fresh time, matching amount and participant access', async () => {
  const a = await funded(0),
    b = await funded(0);
  const { body } = await top(a, 'timeout').expect(201);
  expect(body.status).toBe('pending');
  await request(app)
    .get(root + '/topups/' + body.id)
    .auth(b.token, { type: 'bearer' })
    .expect(404);
  const event = {
    eventId: randomUUID(),
    intentId: body.id,
    amountPaise: 100,
    outcome: 'success' as const,
  };
  const signed = sign(event);
  await hook({ ...signed, body: Buffer.from(signed.body.toString() + ' ') }).expect(401);
  for (const dt of [-600, 600])
    await hook(sign(event, String(Math.floor(Date.now() / 1000) + dt))).expect(401);
  await hook(sign({ ...event, amountPaise: 90 })).expect(409);
  const delivered = await Promise.all(Array.from({ length: 8 }, () => hook(signed).expect(200)));
  expect(delivered.filter(r => !r.body.duplicate)).toHaveLength(1);
  await hook(sign({ ...event, outcome: 'failure' })).expect(409);
  await expect(query('DELETE FROM funding_events')).rejects.toMatchObject({ code: '23514' });
});
it('rejects the same provider event across racing intents without retaining a second posting', async () => {
  const owners = [await funded(0), await funded(0)];
  const intents = await Promise.all(owners.map(a => top(a, 'timeout').expect(201)));
  const eventId = randomUUID();
  const deliveries = intents.map(({ body }) =>
    sign({ eventId, intentId: body.id, amountPaise: 100, outcome: 'success' })
  );
  const responses = await Promise.all(deliveries.map(hook));
  expect(responses.map(r => r.status).sort()).toEqual([200, 409]);
  const balances = await query(
    'SELECT balance FROM wallets WHERE id=ANY($1::uuid[]) ORDER BY balance',
    [owners.map(a => a.id)]
  );
  expect(balances.rows).toEqual([{ balance: '0' }, { balance: '100' }]);
  expect((await query('SELECT FROM funding_events WHERE event_id=$1', [eventId])).rowCount).toBe(1);
});
it('serializes partial returns, refuses over-refunds, changed retries, chains and foreign access', async () => {
  const a = await funded(100),
    b = await funded(100),
    c = await funded(0);
  const id = (await send(a, b, 100).expect(201)).body.transactionId;
  await refund(a, id, 20).expect(404);
  await refund(c, id, 20).expect(404);
  const key = randomUUID();
  const first = await refund(b, id, 40, key).expect(201);
  expect((await refund(b, id, 40, key).expect(201)).body).toEqual(first.body);
  await refund(b, id, 30, key).expect(409);
  await refund(a, first.body.transactionId, 40).expect(404);
  await refund(b, id).expect(422);
  const attempts = await Promise.all(Array.from({ length: 10 }, () => refund(b, id, 30)));
  expect(attempts.filter(r => r.status === 201)).toHaveLength(2);
  expect(attempts.filter(r => r.status === 422)).toHaveLength(8);
  const other = (await send(b, a, 1, 'other').expect(201)).body.transactionId;
  await expect(
    query(
      "INSERT INTO payment_returns(original_id,request_key,kind,amount,transaction_id) VALUES($1,gen_random_uuid(),'refund',1,$2)",
      [id, other]
    )
  ).rejects.toMatchObject({ code: '23514' });
});
it('persists insufficient returns, then reverses with a new key and immutable compensating pair', async () => {
  const a = await funded(80),
    b = await funded(0);
  const original = (await send(a, b, 40).expect(201)).body.transactionId;
  await send(b, a, 40).expect(201);
  const key = randomUUID();
  await refund(b, original, 40, key).expect(422);
  await send(a, b, 40, 'more').expect(201);
  await refund(b, original, 40, key).expect(422);
  const reverse = await refund(b, original).expect(201);
  expect(reverse.body.transactionId).not.toBe(original);
  await refund(b, original).expect(422);
  await expect(query('UPDATE payment_returns SET amount=1')).rejects.toMatchObject({
    code: '23514',
  });
});
