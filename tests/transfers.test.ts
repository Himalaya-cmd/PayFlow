import { randomUUID } from 'node:crypto';
import { describe, it, expect, beforeEach } from 'vitest';
import request from 'supertest';
import { query } from '../src/shared/database/index.js';
import { app, funded, history, send, checkState, type Actor } from './transfer-fixtures.js';

let a: Actor;
let b: Actor;
let authToken: string;
let walletAId: string;
let walletBId: string;

beforeEach(async () => {
  a = await funded(100000);
  b = await funded(50000);
  authToken = a.token;
  walletAId = a.id;
  walletBId = b.id;
});

describe('POST /api/v1/transfers', () => {
  it('should successfully transfer between wallets', async () => {
    const idempotencyKey = randomUUID();

    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 10000, // ₹100
        description: 'Test transfer',
      });

    expect(res.status).toBe(201);
    expect(res.body.transactionId).toBeDefined();
    expect(res.body.status).toBe('completed');
    expect(res.body.amountPaise).toBe(10000);
    expect(res.body.fromWallet.id).toBe(walletAId);
    expect(res.body.toWallet.id).toBe(walletBId);
    expect(res.body.fromWallet.balanceAfterPaise).toBe(90000); // 100000 - 10000
    expect(res.body.toWallet).toEqual({ id: walletBId });
    await checkState(a, b, 90000, 60000, 1);
  });

  it('should return 422 for insufficient funds', async () => {
    const idempotencyKey = randomUUID();

    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 200000, // More than wallet A's balance (100000)
        description: 'Should fail',
      });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(res.body.error.message).toContain('Insufficient funds');
  }, 10000);

  it('should prevent transfer to same wallet', async () => {
    const idempotencyKey = randomUUID();

    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletAId, // Same as from wallet
        amountPaise: 10000,
      });

    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(res.body.error.message).toContain('same wallet');
  }, 10000);

  it('should enforce idempotency - duplicate request returns same result', async () => {
    const idempotencyKey = randomUUID();

    // First request
    const res1 = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 5000,
      });

    expect(res1.status).toBe(201);
    const transactionId = res1.body.transactionId;

    // Second request with same idempotency key
    const res2 = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 5000,
      });

    expect(res2.status).toBe(201);
    expect(res2.body.transactionId).toBe(transactionId);
    expect(res2.body.status).toBe('completed');

    // Wallet balances should only be affected once
    const walletA = await query<{ balance: string }>(`SELECT balance FROM wallets WHERE id = $1`, [
      walletAId,
    ]);
    const walletB = await query<{ balance: string }>(`SELECT balance FROM wallets WHERE id = $1`, [
      walletBId,
    ]);
    expect(walletA.rows[0].balance).toBe('95000'); // 100000 - 5000 (only once)
    expect(walletB.rows[0].balance).toBe('55000'); // 50000 + 5000 (only once)
  });

  it('should reject duplicate idempotency key with different parameters', async () => {
    const idempotencyKey = randomUUID();

    // First request
    await request(app).post('/api/v1/transfers').set('Authorization', `Bearer ${authToken}`).send({
      idempotencyKey,
      toWalletId: walletBId,
      amountPaise: 1000,
    });

    // Second request with same key but different amount
    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 2000, // Different amount
      });

    expect(res.status).toBe(409);
    expect(res.body.error.code).toBe('CONFLICT');
    expect(res.body.error.message).toContain('Idempotency key already used');
  });

  it('should return 400 for invalid amount (zero or negative)', async () => {
    const idempotencyKey = randomUUID();

    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 0, // Invalid
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('should return 400 for invalid toWalletId format', async () => {
    const idempotencyKey = randomUUID();

    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: 'not-a-uuid',
        amountPaise: 10000,
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('VALIDATION_ERROR');
  });

  it('should return 401 without authentication', async () => {
    const idempotencyKey = randomUUID();

    const res = await request(app).post('/api/v1/transfers').send({
      idempotencyKey,
      toWalletId: walletBId,
      amountPaise: 10000,
    });

    expect(res.status).toBe(401);
    await checkState(a, b, 100000, 50000, 0);
  });

  it('should create double-entry ledger entries', async () => {
    const idempotencyKey = randomUUID();

    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 25000,
      });

    expect(res.status).toBe(201);
    const transactionId = res.body.transactionId;

    // Verify ledger entries exist
    const ledgerEntries = await query(
      `SELECT wallet_id, entry_type, amount, balance_after
       FROM ledger_entries
       WHERE transaction_id = $1
       ORDER BY entry_type`,
      [transactionId]
    );

    expect(ledgerEntries.rows).toHaveLength(2);

    const debitEntry = ledgerEntries.rows.find(r => r.entry_type === 'debit');
    const creditEntry = ledgerEntries.rows.find(r => r.entry_type === 'credit');

    expect(debitEntry).toBeDefined();
    expect(debitEntry!.wallet_id).toBe(walletAId);
    expect(Number(debitEntry!.amount)).toBe(25000);
    expect(Number(debitEntry!.balance_after)).toBe(75000); // 100000 - 25000

    expect(creditEntry).toBeDefined();
    expect(creditEntry!.wallet_id).toBe(walletBId);
    expect(Number(creditEntry!.amount)).toBe(25000);
    expect(Number(creditEntry!.balance_after)).toBe(75000); // 50000 + 25000
  });

  it('should verify wallet balances match ledger entries', async () => {
    const idempotencyKey = randomUUID();

    await request(app).post('/api/v1/transfers').set('Authorization', `Bearer ${authToken}`).send({
      idempotencyKey,
      toWalletId: walletBId,
      amountPaise: 30000,
    });

    // Get final wallet balances
    const walletA = await query<{ balance: string }>(`SELECT balance FROM wallets WHERE id = $1`, [
      walletAId,
    ]);
    const walletB = await query<{ balance: string }>(`SELECT balance FROM wallets WHERE id = $1`, [
      walletBId,
    ]);

    // Get latest ledger entries for each wallet
    const ledgerA = await query<{ balance_after: number }>(
      `SELECT balance_after FROM ledger_entries WHERE wallet_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [walletAId]
    );
    const ledgerB = await query<{ balance_after: number }>(
      `SELECT balance_after FROM ledger_entries WHERE wallet_id = $1 ORDER BY created_at DESC LIMIT 1`,
      [walletBId]
    );

    // Wallet balance should match latest ledger entry's balance_after
    // Note: pg returns BIGINT as string, so use Number() for both sides
    expect(Number(walletA.rows[0].balance)).toBe(Number(ledgerA.rows[0].balance_after));
    expect(Number(walletB.rows[0].balance)).toBe(Number(ledgerB.rows[0].balance_after));
  });
});

it('limits detail to participants and hides private snapshots and keys', async () => {
  const other = await funded(0);
  const result = await send(a, b, 123).expect(201);
  const id = result.body.transactionId;
  for (const actor of [a, b]) {
    const detail = await history(actor, '/' + id.toUpperCase()).expect(200);
    expect(detail.body).toEqual({
      transactionId: id,
      amountPaise: 123,
      status: 'completed',
      direction: actor === a ? 'sent' : 'received',
      fromWallet: { id: a.id },
      toWallet: { id: b.id },
      description: null,
      createdAt: expect.any(String),
      completedAt: expect.any(String),
    });
    const list = await history(actor).expect(200);
    expect(list.body.transfers).toEqual([detail.body]);
  }
  await history(other, '/' + id).expect(404);
  await history(other, '/' + randomUUID()).expect(404);
  await history(a, '/invalid').expect(400);
  expect((await history(other)).body.transfers).toEqual([]);
  await request(app)
    .get('/api/v1/transfers/' + id)
    .expect(401);
  await request(app).get('/api/v1/transfers').expect(401);
});

it('validates numeric pagination and applies deterministic ordering', async () => {
  await send(a, b, 1, 'one').expect(201);
  await send(b, a, 1, 'two').expect(201);
  const expected = await query(
    'SELECT id FROM transactions WHERE source_wallet_id=$1 OR destination_wallet_id=$1 ORDER BY created_at DESC,id DESC',
    [a.id]
  );
  for (const offset of [0, 1]) {
    const res = await history(a, '?limit=1&offset=' + offset).expect(200);
    expect(res.body).toMatchObject({ limit: 1, offset });
    expect(res.body.transfers.map((t: { transactionId: string }) => t.transactionId)).toEqual([
      expected.rows[offset].id,
    ]);
  }
  for (const bad of [
    'limit=0',
    'limit=101',
    'offset=-1',
    'limit=1.5',
    'limit=1&limit=2',
    'offset=100001',
    'userId=x',
  ]) {
    await history(a, '?' + bad).expect(400);
  }
});
