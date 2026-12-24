/**
 * PayFlow Transfer Repository
 *
 * Database operations for transfers, transactions, and ledger entries.
 */

import type { PoolClient, QueryResultRow } from 'pg';
import { query, queryWithClient } from '../../../shared/database/index.js';
import { logger } from '../../../shared/logging/index.js';

export interface TransactionRecord {
  id: string;
  idempotency_key: string;
  source_wallet_id: string | null;
  destination_wallet_id: string | null;
  amount: string; // BIGINT in paise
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
  amount: string; // BIGINT in paise
  balance_after: string; // BIGINT in paise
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
  logger.debug({ transactionId: transaction.id }, 'Transaction created (pending)');
  return transaction;
}

/**
 * Find transaction by idempotency key (for idempotency check).
 */
export async function findTransactionByIdempotencyKey(
  client: PoolClient,
  sourceWalletId: string,
  idempotencyKey: string
): Promise<TransactionRecord | null> {
  const queryFn = <T extends QueryResultRow>(text: string, params?: unknown[]) =>
    queryWithClient<T>(client, text, params);

  const result = await queryFn<TransactionRecord>(
    `SELECT id, idempotency_key, source_wallet_id, destination_wallet_id, amount, status, type, description, created_at, completed_at
     FROM transactions
     WHERE source_wallet_id = $1 AND idempotency_key = $2`,
    [sourceWalletId, idempotencyKey]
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
 * Each transaction can have one entry per side. V008 checks the pair at commit.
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

export async function getDebitSnapshot(client: PoolClient, transactionId: string, walletId: string) {
  const result = await queryWithClient<{ balance_after: string }>(
    client,
    `SELECT balance_after FROM ledger_entries
     WHERE transaction_id = $1 AND wallet_id = $2 AND entry_type = 'debit'`,
    [transactionId, walletId]
  );
  const debit = result.rows[0];
  if (!debit) throw new Error('Missing transfer debit');
  return debit.balance_after;
}

interface HistoryRow {
  id: string;
  status: TransactionRecord['status'];
  amount: string;
  description: string | null;
  source_wallet_id: string;
  destination_wallet_id: string;
  direction: 'sent' | 'received';
  created_at: Date;
  completed_at: Date | null;
}

// Select only data shared by participants. Never select a key or a balance here.
export async function participantTransfers(
  userId: string, limit: number, offset: number, transactionId?: string
) {
  const result = await query<HistoryRow>(
    `SELECT t.id, t.status, t.amount, t.description, t.source_wallet_id, t.destination_wallet_id,
            t.created_at, t.completed_at,
            CASE WHEN w.id = t.source_wallet_id THEN 'sent' ELSE 'received' END AS direction
     FROM wallets w JOIN transactions t ON w.id IN (t.source_wallet_id, t.destination_wallet_id)
     WHERE w.user_id = $1 AND t.type = 'transfer' AND ($2::uuid IS NULL OR t.id = $2)
     ORDER BY t.created_at DESC, t.id DESC LIMIT $3 OFFSET $4`,
    [userId, transactionId ?? null, limit, offset]
  );
  return result.rows;
}
