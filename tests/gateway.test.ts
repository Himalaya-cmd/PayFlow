import { randomUUID, createHmac } from 'node:crypto';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { it, expect, afterEach } from 'vitest';
import request from 'supertest';
import { app, funded, type Actor, send } from './transfer-fixtures.js';
import { query } from '../src/shared/database/index.js';
import { deliver } from '../src/modules/merchant/delivery.js';

const api = '/api/v1/gateway/';
const post = (a: Actor, path: string, body: object) =>
  request(app)
    .post(api + path)
    .auth(a.token, { type: 'bearer' })
    .send(body);
const get = (a: Actor, path = 'merchant') =>
  request(app)
    .get(api + path)
    .auth(a.token, { type: 'bearer' });
async function shop() {
  const a = await funded(0);
  await post(a, 'merchant', { name: 'Mango Press' }).expect(201);
  return a;
}
const order = { reference: 'BK-32', amountPaise: 100, expiresIn: 300 };
afterEach(async () => {
  expect((await query('SELECT * FROM reconciliation_issues')).rows).toEqual([]);
  expect(
    (
      await query(
        'SELECT sum(balance)=sum(amount) conserved FROM wallets JOIN wallet_openings ON id=wallet_id'
      )
    ).rows[0]?.['conserved']
  ).toBe(true);
});
it('isolates revenue and enforces one paid receipt despite racing checkouts and refunds', async () => {
  const a = await shop(),
    b = await shop(),
    c = await funded(500),
    d = await funded(500);
  await get(c).expect(403);
  await post(c, 'orders', order).expect(403);
  const first = (await post(a, 'orders', order).expect(201)).body;
  const path = 'checkout/' + first.id;
  expect((await post(a, 'orders', order).expect(201)).body.id).toBe(first.id);
  await post(a, 'orders', { ...order, amountPaise: 101 }).expect(409);
  expect((await post(b, 'orders', order).expect(201)).body.id).not.toBe(first.id);
  const body = { idempotencyKey: randomUUID() };
  await post(a, path, body).expect(403);
  await post(c, path, { ...body, amountPaise: 1 }).expect(400);
  const race = await Promise.all([post(c, path, body), post(d, path, body)]);
  expect(race.map(r => r.status).sort()).toEqual([201, 409]);
  const payer = race[0]!.status === 201 ? c : d;
  const receipt = (await post(payer, path, body).expect(201)).body;
  expect((await get(b, path)).body.transactionId).toBeNull();
  const refund = (actor: Actor) =>
    request(app)
      .post('/api/v1/operations/payments/' + receipt.transactionId + '/returns')
      .auth(actor.token, { type: 'bearer' })
      .send({ kind: 'refund', amountPaise: 25, idempotencyKey: randomUUID() });
  await refund(b).expect(404);
  await refund(a).expect(201);
  const result = (await get(a).expect(200)).body;
  expect(result.daily[0]).toMatchObject({ grossPaise: '100', netPaise: '75' });
  expect(result.shop.balance).toBe('75');
  expect(result.orders[0].returnedPaise).toBe(25);
  expect((await get(b)).body.daily).toEqual([]);
  expect((await query('SELECT * FROM merchant_deliveries')).rowCount).toBe(2);
  const id = String(
    (await query('SELECT wallet_id FROM merchants WHERE id=$1', [result.shop.id])).rows[0]?.[
      'wallet_id'
    ]
  );
  await send(c, { id, token: '' }, 10).expect(404);
});
it('rejects expired checkouts and never reopens a failed attempt after funding', async () => {
  const a = await shop(),
    c = await funded(0);
  const path =
    'checkout/' + (await post(a, 'orders', { ...order, expiresIn: 1 }).expect(201)).body.id;
  const body = { idempotencyKey: randomUUID() };
  await post(c, path, body).expect(422);
  await send(await funded(100), c, 100).expect(201);
  await post(c, path, body).expect(422);
  await delay(1100);
  expect((await get(c, path)).body.status).toBe('expired');
  await post(c, path, { idempotencyKey: randomUUID() }).expect(422);
});
it('signs actual HTTP requests and retries with the same event before quarantine', async () => {
  const a = await shop(),
    c = await funded(500);
  const path = 'checkout/' + (await post(a, 'orders', order).expect(201)).body.id;
  const tx = (await post(c, path, { idempotencyKey: randomUUID() }).expect(201)).body.transactionId;
  await request(app)
    .post('/api/v1/operations/payments/' + tx + '/returns')
    .auth(a.token, { type: 'bearer' })
    .send({ kind: 'reversal', idempotencyKey: randomUUID() })
    .expect(201);
  const rows = await query('SELECT id,signing_key FROM merchants');
  const keys = new Map(rows.rows.map(r => [r['id'], r['signing_key']]));
  const ids: string[] = [];
  let valid = true;
  const server = createServer((req, res) => {
    let data = '';
    req.on('data', chunk => (data += chunk));
    req.on('end', () => {
      valid &&=
        req.headers['payflow-signature'] ===
        createHmac('sha256', String(keys.get(JSON.parse(data).merchantId)))
          .update(req.headers['payflow-timestamp'] + '.' + data)
          .digest('hex');
      ids.push(JSON.parse(data).id);
      // Only the sale succeeds on its second attempt. Other events exhaust
      // their own budgets, regardless of the order of equally due jobs.
      const sale = JSON.parse(data).transactionId === tx;
      const attempts = ids.filter(id => id === ids.at(-1)).length;
      res.writeHead(sale && attempts === 2 ? 204 : 503).end();
    });
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const addr = server.address();
  if (!addr || typeof addr === 'string') throw Error();
  const url = new URL('http://127.0.0.1:' + addr.port);
  try {
    const count = Number(
      (await query('SELECT count(*) FROM merchant_deliveries')).rows[0]?.['count']
    );
    for (let i = 0; i < (count - 1) * 5 + 2; i++) {
      expect(await deliver(url)).toBe(true);
      if (i === 0)
        expect(
          (await query('SELECT FROM merchant_deliveries WHERE attempts=1 AND due_at>now()'))
            .rowCount
        ).toBe(1);
      await query('UPDATE merchant_deliveries SET due_at=now()');
    }
    expect(valid).toBe(true);
    expect(new Set(ids).size).toBe(count);
    expect(await deliver(url)).toBe(false);
    expect(
      (
        await query(
          'SELECT FROM merchant_deliveries WHERE transaction_id=$1 AND delivered_at IS NOT NULL AND attempts=2',
          [tx]
        )
      ).rowCount
    ).toBe(1);
    expect(
      (await query('SELECT FROM merchant_deliveries WHERE dead_at IS NOT NULL AND attempts=5'))
        .rowCount
    ).toBe(count - 1);
  } finally {
    server.close();
  }
});
