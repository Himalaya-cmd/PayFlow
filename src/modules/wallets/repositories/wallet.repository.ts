/**
 * PayFlow Wallet Repository
 *
 * Database operations for wallets table.
 */

import type { PoolClient, QueryResultRow } from 'pg';
import { query, queryWithClient } from '../../../shared/database/index.js';
import { logger } from '../../../shared/logging/index.js';

// pg returns int8 as decimal text. Keep the existing numeric API exact.
export function parseBalance(value: string): number {
  const amount = Number(value);
  if (!Number.isSafeInteger(amount) || amount < 0) throw new RangeError('Invalid wallet balance');
  return amount;
}

export interface WalletRecord {
  id: string;
  user_id: string;
  balance: string; // BIGINT in paise
  currency: string;
  created_at: Date;
  updated_at: Date;
}

type Wallet = Omit<WalletRecord, 'balance'> & { balance: number };

function toWallet(record: WalletRecord): Wallet {
  return { ...record, balance: parseBalance(record.balance) };
}

export interface CreateWalletInput {
  userId: string;
  currency?: string;
}

/**
 * Create a wallet for a user.
 * Uses ON CONFLICT to handle race conditions.
 */
export async function createWallet(
  client: PoolClient | null,
  input: CreateWalletInput
): Promise<Wallet> {
  const queryFn = client
    ? <T extends QueryResultRow>(text: string, params?: unknown[]) => queryWithClient<T>(client, text, params)
    : <T extends QueryResultRow>(text: string, params?: unknown[]) => query<T>(text, params);

  const result = await queryFn<WalletRecord>(
    `INSERT INTO wallets (user_id, currency)
     VALUES ($1, $2)
     ON CONFLICT (user_id) DO NOTHING
     RETURNING id, user_id, balance, currency, created_at, updated_at`,
    [input.userId, input.currency ?? 'INR']
  );

  // If wallet already existed, fetch it
  if (result.rows.length === 0) {
    const existing = await queryFn<WalletRecord>(
      `SELECT id, user_id, balance, currency, created_at, updated_at
       FROM wallets WHERE user_id = $1`,
      [input.userId]
    );
    const wallet = existing.rows[0] as unknown as WalletRecord | undefined;
    if (!wallet) throw new Error('Wallet not found after creation');
    return toWallet(wallet);
  }

  const wallet = result.rows[0] as unknown as WalletRecord;
  if (!wallet) throw new Error('Wallet creation failed');
  logger.debug({ walletId: wallet.id, userId: input.userId }, 'Wallet created');
  return toWallet(wallet);
}

/**
 * Get wallet by user ID.
 */
export async function getWalletByUserId(userId: string, walletId?: string): Promise<Wallet | null> {
  const result = await query<WalletRecord>(
    `SELECT id, user_id, balance, currency, created_at, updated_at
     FROM wallets
     WHERE user_id = $1 AND ($2::uuid IS NULL OR id = $2)`,
    [userId, walletId ?? null]
  );

  return result.rows[0] ? toWallet(result.rows[0]) : null;
}

export async function lockTransferWallets(client: PoolClient, userId: string, recipientId: string) {
  // Let PostgreSQL order canonical UUIDs, even for transfers in opposite directions.
  const result = await queryWithClient<WalletRecord>(
    client,
    `SELECT id, user_id, balance, currency, created_at, updated_at FROM wallets
     WHERE user_id = $1 OR id = $2 ORDER BY id FOR UPDATE`,
    [userId, recipientId]
  );
  const wallets = result.rows.map(toWallet);
  return {
    source: wallets.find(wallet => wallet.user_id === userId),
    destination: wallets.find(wallet => wallet.id === recipientId),
  };
}

/**
 * Update wallet balance (add/subtract amount in paise).
 * Uses row-level locking for concurrency safety.
 */
export async function updateBalance(
  client: PoolClient,
  walletId: string,
  amountDelta: number // positive for credit, negative for debit
): Promise<Wallet> {
  const result = await queryWithClient<WalletRecord>(
    client,
    `UPDATE wallets
     SET balance = balance + $2, updated_at = NOW()
     WHERE id = $1
     RETURNING id, user_id, balance, currency, created_at, updated_at`,
    [walletId, amountDelta]
  );

  if (result.rows.length === 0) {
    throw new Error(`Wallet not found: ${walletId}`);
  }

  const wallet = result.rows[0];
  if (!wallet) throw new Error('Wallet update failed');
  logger.debug({ walletId, amountDelta, newBalance: wallet.balance }, 'Wallet balance updated');
  return toWallet(wallet);
}
