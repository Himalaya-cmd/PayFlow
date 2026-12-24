/**
 * PayFlow Wallet Repository
 *
 * Database operations for wallets table.
 */

import type { PoolClient, QueryResultRow } from 'pg';
import { query, queryWithClient } from '../../../shared/database/index.js';
import { logger } from '../../../shared/logging/index.js';

export interface WalletRecord {
  id: string;
  user_id: string;
  balance: number; // BIGINT in paise
  currency: string;
  created_at: Date;
  updated_at: Date;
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
): Promise<WalletRecord> {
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
    return wallet;
  }

  const wallet = result.rows[0] as unknown as WalletRecord;
  if (!wallet) throw new Error('Wallet creation failed');
  logger.debug({ walletId: wallet.id, userId: input.userId }, 'Wallet created');
  return wallet;
}

/**
 * Get wallet by user ID.
 */
export async function getWalletByUserId(userId: string): Promise<WalletRecord | null> {
  const result = await query<WalletRecord>(
    `SELECT id, user_id, balance, currency, created_at, updated_at
     FROM wallets
     WHERE user_id = $1`,
    [userId]
  );

  return (result.rows[0] as WalletRecord | undefined) ?? null;
}

/**
 * Get wallet by wallet ID.
 */
export async function getWalletById(walletId: string): Promise<WalletRecord | null> {
  const result = await query<WalletRecord>(
    `SELECT id, user_id, balance, currency, created_at, updated_at
     FROM wallets
     WHERE id = $1`,
    [walletId]
  );

  return (result.rows[0] as WalletRecord | undefined) ?? null;
}

/**
 * Update wallet balance (add/subtract amount in paise).
 * Uses row-level locking for concurrency safety.
 */
export async function updateBalance(
  client: PoolClient,
  walletId: string,
  amountDelta: number // positive for credit, negative for debit
): Promise<WalletRecord> {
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
  return wallet;
}

/**
 * Get wallet balance for display (returns paise as number).
 */
export async function getBalance(walletId: string): Promise<number | null> {
  const result = await query<{ balance: number }>(
    `SELECT balance FROM wallets WHERE id = $1`,
    [walletId]
  );

  return result.rows[0]?.balance ?? null;
}