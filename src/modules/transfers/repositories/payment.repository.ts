import type { PoolClient } from 'pg';
import { query } from '../../../shared/database/index.js';
import { IdempotencyError, NotFoundError } from '../../../shared/errors/index.js';
import type { TransferInput } from '../validation/transfer.schema.js';

export type FailureCode = 'missing' | 'self' | 'currency' | 'insufficient' | 'overflow';

interface Payment {
  state: 'pending' | 'completed' | 'failed';
  failure_code: FailureCode | null;
  available: string | null;
  transaction_id: string | null;
}

// Autocommit admission survives a process exit before the financial transaction.
// A unique-key wait can finish after this statement's snapshot. Read in a new statement.
export async function admitPayment(userId: string, input: TransferInput) {
  const terms = [userId, input.idempotencyKey, input.toWalletId, input.amountPaise];
  await query(
    `INSERT INTO payment_requests
       (source_wallet_id, idempotency_key, destination_wallet_id, amount, description)
     SELECT w.id, $2::text, $3::uuid, $4::bigint, $5::text FROM wallets w WHERE w.user_id=$1
       AND NOT EXISTS (SELECT FROM transactions t WHERE t.source_wallet_id=w.id
                       AND t.idempotency_key=$2::text)
     ON CONFLICT (source_wallet_id, idempotency_key) DO NOTHING`,
    [...terms, input.description ?? null]
  );
  const result = await query<{ id: string; matches: boolean; description: string | null }>(
    `SELECT w.id, p.destination_wallet_id=$3::uuid AND p.amount=$4
           AS matches, p.description
     FROM wallets w LEFT JOIN payment_requests p
       ON p.source_wallet_id=w.id AND p.idempotency_key=$2
     WHERE w.user_id=$1`,
    terms
  );
  const source = result.rows[0];
  if (!source) throw new NotFoundError('Source wallet');
  if (!source.matches || (source.description?.trim() || undefined) !== input.description) {
    throw new IdempotencyError(input.idempotencyKey);
  }
  return source.id;
}

export async function lockPayment(client: PoolClient, source: string, key: string) {
  const result = await client.query<Payment>(
    `SELECT state, failure_code, available, transaction_id
     FROM payment_requests WHERE source_wallet_id=$1 AND idempotency_key=$2 FOR UPDATE`,
    [source, key]
  );
  if (!result.rows[0]) throw new Error('Payment request missing');
  return result.rows[0];
}

export async function resolvePayment(
  client: PoolClient,
  source: string,
  key: string,
  outcome: { transactionId: string } | { failure: FailureCode; available?: number }
) {
  const success = 'transactionId' in outcome;
  const result = await client.query(
    `UPDATE payment_requests SET state=$3, transaction_id=$4, failure_code=$5, available=$6
     WHERE source_wallet_id=$1 AND idempotency_key=$2 AND state='pending'`,
    [
      source,
      key,
      success ? 'completed' : 'failed',
      success ? outcome.transactionId : null,
      success ? null : outcome.failure,
      success ? null : (outcome.available ?? null),
    ]
  );
  if (result.rowCount !== 1) throw new Error('Payment transition failed');
}
