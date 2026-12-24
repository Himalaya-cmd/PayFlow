/**
 * PayFlow Transfer Repository
 *
 * Database operations for transfers, transactions, and ledger entries.
 */

import type { PoolClient, QueryResultRow } from 'pg';
import { queryWithClient } from '../../../shared/database/index.js';
import { logger } from '../../../shared/logging/index.js';

export interface TransactionRecord {
  id: string;
  idempotency_key: string;
  source_wallet_id: string | null;
  destination_wallet_id: string | null;
  amount: number; // BIGINT in paise
  status: 'pending' | 'completed' | 'failed';
  type: 'transfer' | 'deposit' | 'withdrawal';
  description: string | null;
  created_at: Date;
  completed_at: Date | null;
}

export interface LedgerEntryRecord {
  id: string;
  transaction_id: string;
  wallet_id: string;
  entry_type: 'debit' | 'credit';
  amount: number; // BIGINT in paise
  balance_after: number; // BIGINT in paise
  created_at: Date;
}

export interface CreateTransactionInput {
  idempotencyKey: string;
  sourceWalletId: string | null;
  destinationWalletId: string | null;
  amount: number; // paise
  type: 'transfer' | 'deposit' | 'withdrawal';
  description?: string;
}

export interface CreateLedgerEntryInput {
  transactionId: string;
  walletId: string;
  entryType: 'debit' | 'credit';
  amount: number; // paise
  balanceAfter: number; // paise
}

/**
 * Create a transaction record with PENDING status.
 */
export async function createTransaction(
  client: PoolClient,
  input: CreateTransactionInput
): Promise<TransactionRecord> {
  const queryFn = <T extends QueryResultRow>(text: string, params?: unknown[]) =>
    queryWithClient<T>(client, text, params);

  const result = await queryFn<TransactionRecord>(
    `INSERT INTO transactions (idempotency_key, source_wallet_id, destination_wallet_id, amount, type, description, status)
     VALUES ($1, $2, $3, $4, $5, $6, 'pending')
     RETURNING id, idempotency_key, source_wallet_id, destination_wallet_id, amount, status, type, description, created_at, completed_at`,
    [
      input.idempotencyKey,
      input.sourceWalletId,
      input.destinationWalletId,
      input.amount,
      input.type,
      input.description ?? null,
    ]
  );

  if (result.rows.length === 0) {
    throw new Error('Transaction creation failed');
  }

  const transaction = result.rows[0];
  if (!transaction) throw new Error('Transaction creation failed');
  logger.debug({ transactionId: transaction.id, idempotencyKey: input.idempotencyKey }, 'Transaction created (pending)');
  return transaction;
}

/**
 * Find transaction by idempotency key (for idempotency check).
 */
export async function findTransactionByIdempotencyKey(
  client: PoolClient,
  idempotencyKey: string
): Promise<TransactionRecord | null> {
  const queryFn = <T extends QueryResultRow>(text: string, params?: unknown[]) =>
    queryWithClient<T>(client, text, params);

  const result = await queryFn<TransactionRecord>(
    `SELECT id, idempotency_key, source_wallet_id, destination_wallet_id, amount, status, type, description, created_at, completed_at
     FROM transactions
     WHERE idempotency_key = $1`,
    [idempotencyKey]
  );

  return (result.rows[0] as TransactionRecord | undefined) ?? null;
}

/**
 * Update transaction status to completed or failed.
 */
export async function updateTransactionStatus(
  client: PoolClient,
  transactionId: string,
  status: 'completed' | 'failed'
): Promise<TransactionRecord> {
  const queryFn = <T extends QueryResultRow>(text: string, params?: unknown[]) =>
    queryWithClient<T>(client, text, params);

  const result = await queryFn<TransactionRecord>(
    `UPDATE transactions
     SET status = $2::varchar, completed_at = CASE WHEN $2 = 'completed' THEN NOW() ELSE completed_at END
     WHERE id = $1
     RETURNING id, idempotency_key, source_wallet_id, destination_wallet_id, amount, status, type, description, created_at, completed_at`,
    [transactionId, status]
  );

  if (result.rows.length === 0) {
    throw new Error(`Transaction not found: ${transactionId}`);
  }

  const transaction = result.rows[0];
  if (!transaction) throw new Error('Transaction update failed');
  logger.debug({ transactionId, status }, 'Transaction status updated');
  return transaction;
}

/**
 * Create a ledger entry (debit or credit).
 * Ledger entries are immutable - this will fail if entry already exists for this transaction+wallet.
 */
export async function createLedgerEntry(
  client: PoolClient,
  input: CreateLedgerEntryInput
): Promise<LedgerEntryRecord> {
  const queryFn = <T extends QueryResultRow>(text: string, params?: unknown[]) =>
    queryWithClient<T>(client, text, params);

  const result = await queryFn<LedgerEntryRecord>(
    `INSERT INTO ledger_entries (transaction_id, wallet_id, entry_type, amount, balance_after)
     VALUES ($1, $2, $3, $4, $5)
     RETURNING id, transaction_id, wallet_id, entry_type, amount, balance_after, created_at`,
    [input.transactionId, input.walletId, input.entryType, input.amount, input.balanceAfter]
  );

  if (result.rows.length === 0) {
    throw new Error('Ledger entry creation failed');
  }

  const entry = result.rows[0];
  if (!entry) throw new Error('Ledger entry creation failed');
  logger.debug(
    { transactionId: input.transactionId, walletId: input.walletId, type: input.entryType, amount: input.amount },
    'Ledger entry created'
  );
  return entry;
}

/**
 * Get ledger entries for a transaction.
 */
export async function getLedgerEntriesByTransaction(
  client: PoolClient,
  transactionId: string
): Promise<LedgerEntryRecord[]> {
  const queryFn = <T extends QueryResultRow>(text: string, params?: unknown[]) =>
    queryWithClient<T>(client, text, params);

  const result = await queryFn<LedgerEntryRecord>(
    `SELECT id, transaction_id, wallet_id, entry_type, amount, balance_after, created_at
     FROM ledger_entries
     WHERE transaction_id = $1
     ORDER BY created_at`,
    [transactionId]
  );

  return result.rows as LedgerEntryRecord[];
}

/**
 * Get ledger entries for a wallet (audit trail).
 */
export async function getLedgerEntriesByWallet(
  client: PoolClient,
  walletId: string,
  limit = 50,
  offset = 0
): Promise<LedgerEntryRecord[]> {
  const queryFn = <T extends QueryResultRow>(text: string, params?: unknown[]) =>
    queryWithClient<T>(client, text, params);

  const result = await queryFn<LedgerEntryRecord>(
    `SELECT id, transaction_id, wallet_id, entry_type, amount, balance_after, created_at
     FROM ledger_entries
     WHERE wallet_id = $1
     ORDER BY created_at DESC
     LIMIT $2 OFFSET $3`,
    [walletId, limit, offset]
  );

  return result.rows as LedgerEntryRecord[];
}

/**
 * Lock wallets for transfer in a consistent order to prevent deadlocks.
 * Always lock the wallet with the lower UUID first.
 */
export async function lockWalletsForTransfer(
  client: PoolClient,
  walletId1: string,
  walletId2: string
): Promise<{ wallet1: string; wallet2: string }> {
  // Order wallets by ID to prevent deadlocks
  const [firstWalletId, secondWalletId] =
    walletId1 < walletId2 ? [walletId1, walletId2] : [walletId2, walletId1];

  // Lock first wallet
  await queryWithClient(client, `SELECT id, balance FROM wallets WHERE id = $1 FOR UPDATE`, [firstWalletId]);

  // Lock second wallet
  await queryWithClient(client, `SELECT id, balance FROM wallets WHERE id = $1 FOR UPDATE`, [secondWalletId]);

  return { wallet1: firstWalletId, wallet2: secondWalletId };
}