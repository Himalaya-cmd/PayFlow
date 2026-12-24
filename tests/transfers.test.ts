/**
 * PayFlow Transfer Integration Tests
 *
 * Tests for wallet-to-wallet transfers with double-entry ledger.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import {
  initializePool,
  closePool,
  query,
  resetPool,
} from '../src/shared/database/index.js';
import { hashPassword } from '../src/shared/utils/crypto.js';

let app: ReturnType<typeof createApp>;
let authToken: string;
let userAId: string;
let userBId: string;
let walletAId: string;
let walletBId: string;

// Test setup: initialize database and create test users/wallets
beforeAll(async () => {
  // Reset pool to pick up test config
  await resetPool();
  initializePool({
    host: process.env['DB_HOST'] ?? 'localhost',
    port: parseInt(process.env['DB_PORT'] ?? '5432', 10),
    database: process.env['DB_NAME'] ?? 'payflow_test',
    user: process.env['DB_USER'] ?? 'payflow',
    password: process.env['DB_PASSWORD'] ?? 'payflow_dev_password',
    max: 20,
    min: 0,
  });

  app = createApp();

  // Create test users directly in database
  const passwordHash = await hashPassword('Test@123');

  const userA = await query<{ id: string }>(
    `INSERT INTO users (email, password_hash, full_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET password_hash = $2
     RETURNING id`,
    ['usera@test.com', passwordHash, 'User A']
  );
  userAId = userA.rows[0].id;

  const userB = await query<{ id: string }>(
    `INSERT INTO users (email, password_hash, full_name)
     VALUES ($1, $2, $3)
     ON CONFLICT (email) DO UPDATE SET password_hash = $2
     RETURNING id`,
    ['userb@test.com', passwordHash, 'User B']
  );
  userBId = userB.rows[0].id;

  // Create wallets for both users
  const walletA = await query<{ id: string }>(
    `INSERT INTO wallets (user_id, currency, balance)
     VALUES ($1, 'INR', 100000)
     ON CONFLICT (user_id) DO UPDATE SET balance = 100000
     RETURNING id`,
    [userAId]
  );
  walletAId = walletA.rows[0].id;

  const walletB = await query<{ id: string }>(
    `INSERT INTO wallets (user_id, currency, balance)
     VALUES ($1, 'INR', 50000)
     ON CONFLICT (user_id) DO UPDATE SET balance = 50000
     RETURNING id`,
    [userBId]
  );
  walletBId = walletB.rows[0].id;

  // Login as user A to get auth token
  const loginRes = await request(app)
    .post('/api/v1/auth/login')
    .send({ email: 'usera@test.com', password: 'Test@123' });

  authToken = loginRes.body.accessToken;
});

afterAll(async () => {
  // Clean up test data
  // Note: ledger_entries are immutable and reference wallets, so we can't delete wallets
  // Just close the pool - the test database will be cleaned up on next run
  await closePool();
});

beforeEach(async () => {
  // Reset wallet balances before each test
  await query(`UPDATE wallets SET balance = 100000 WHERE id = $1`, [walletAId]);
  await query(`UPDATE wallets SET balance = 50000 WHERE id = $1`, [walletBId]);
  // Note: We don't delete transactions/ledger_entries because they're immutable
  // Tests use unique idempotency keys to avoid conflicts
});

describe('POST /api/v1/transfers', () => {
  it('should successfully transfer between wallets', async () => {
    const idempotencyKey = `test-transfer-${Date.now()}-${Math.random()}`;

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
    expect(res.body.toWallet.balanceAfterPaise).toBe(60000); // 50000 + 10000
  });

  it('should return 400 for insufficient funds', async () => {
    const idempotencyKey = `test-insufficient-${Date.now()}-${Math.random()}`;

    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 200000, // More than wallet A's balance (100000)
        description: 'Should fail',
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(res.body.error.message).toContain('Insufficient funds');
  }, 10000);

  it('should prevent transfer to same wallet', async () => {
    const idempotencyKey = `test-self-${Date.now()}-${Math.random()}`;

    const res = await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletAId, // Same as from wallet
        amountPaise: 10000,
      });

    expect(res.status).toBe(400);
    expect(res.body.error.code).toBe('BUSINESS_RULE_VIOLATION');
    expect(res.body.error.message).toContain('same wallet');
  }, 10000);

  it('should enforce idempotency - duplicate request returns same result', async () => {
    const idempotencyKey = `test-idempotent-${Date.now()}-${Math.random()}`;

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
    const walletA = await query<{ balance: number }>(`SELECT balance FROM wallets WHERE id = $1`, [walletAId]);
    const walletB = await query<{ balance: number }>(`SELECT balance FROM wallets WHERE id = $1`, [walletBId]);
    expect(walletA.rows[0].balance).toBe(95000); // 100000 - 5000 (only once)
    expect(walletB.rows[0].balance).toBe(55000); // 50000 + 5000 (only once)
  });

  it('should reject duplicate idempotency key with different parameters', async () => {
    const idempotencyKey = `test-conflict-${Date.now()}-${Math.random()}`;

    // First request
    await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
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
    const idempotencyKey = `test-invalid-amount-${Date.now()}-${Math.random()}`;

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
    const idempotencyKey = `test-invalid-wallet-${Date.now()}-${Math.random()}`;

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
    const idempotencyKey = `test-no-auth-${Date.now()}-${Math.random()}`;

    const res = await request(app)
      .post('/api/v1/transfers')
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 10000,
      });

    expect(res.status).toBe(401);
  });

  it('should create double-entry ledger entries', async () => {
    const idempotencyKey = `test-ledger-${Date.now()}-${Math.random()}`;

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
    const idempotencyKey = `test-balance-${Date.now()}-${Math.random()}`;

    await request(app)
      .post('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`)
      .send({
        idempotencyKey,
        toWalletId: walletBId,
        amountPaise: 30000,
      });

    // Get final wallet balances
    const walletA = await query<{ balance: number }>(`SELECT balance FROM wallets WHERE id = $1`, [walletAId]);
    const walletB = await query<{ balance: number }>(`SELECT balance FROM wallets WHERE id = $1`, [walletBId]);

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

describe('GET /api/v1/transfers/:transactionId', () => {
  it('returns 501 not implemented', async () => {
    const res = await request(app)
      .get('/api/v1/transfers/00000000-0000-0000-0000-000000000000')
      .set('Authorization', `Bearer ${authToken}`);

    expect(res.status).toBe(501);
  });
});

describe('GET /api/v1/transfers', () => {
  it('returns 501 not implemented', async () => {
    const res = await request(app)
      .get('/api/v1/transfers')
      .set('Authorization', `Bearer ${authToken}`);

    expect(res.status).toBe(501);
  });
});