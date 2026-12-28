/**
 * PayFlow Database Transaction Helper
 *
 * Provides a safe transaction wrapper that:
 * - Acquires a client from the pool
 * - Executes BEGIN
 * - Runs the callback with the client
 * - Commits on success, rolls back on failure
 * - Always releases the client back to the pool
 * - Preserves original errors even if rollback fails
 */

import { type PoolClient } from 'pg';
import { getPool, queryWithClient } from './pool.js';
import { logger } from '../logging/index.js';
import { transaction } from '../metrics.js';

/**
 * Transaction callback signature.
 * Receives a pool client that is already in a transaction.
 */
export type TransactionCallback<T> = (client: PoolClient) => Promise<T>;

/**
 * Execute a callback within a database transaction.
 *
 * @param callback - Async function that receives a transaction client
 * @returns The callback's return value
 * @throws The original error from the callback (or commit/rollback errors)
 */
export async function withTransaction<T>(callback: TransactionCallback<T>): Promise<T> {
  const pool = getPool();
  const client: PoolClient = await pool.connect().catch((error: unknown) => {
    transaction('unavailable');
    throw error;
  });

  let discard = false;
  let awaitingCommit = false;
  try {
    await client.query('BEGIN');
    const result = await callback(client);
    awaitingCommit = true;
    const commit = await client.query('COMMIT');
    awaitingCommit = false;
    // PostgreSQL returns ROLLBACK if a callback swallowed a SQL error.
    if (commit.command !== 'COMMIT') throw new Error('Transaction did not commit');
    transaction('commit');
    return result;
  } catch (error) {
    // A transport error during COMMIT can leave the outcome unknown.
    // Retire that session even if a later ROLLBACK appears to succeed.
    discard = awaitingCommit;
    transaction(awaitingCommit ? 'unknown' : 'rollback');
    try {
      await client.query('ROLLBACK');
    } catch {
      discard = true;
      logger.error('Rollback failed, discarding database connection');
    }
    throw error;
  } finally {
    client.release(discard);
  }
}

/**
 * Execute a callback within a transaction with a savepoint.
 * Useful for nested transaction-like behavior.
 */
export async function withSavepoint<T>(
  client: PoolClient,
  savepointName: string,
  callback: (client: PoolClient) => Promise<T>
): Promise<T> {
  if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,62}$/.test(savepointName))
    throw new Error('Invalid savepoint name');
  await queryWithClient(client, `SAVEPOINT ${savepointName}`);
  try {
    const result = await callback(client);
    await queryWithClient(client, `RELEASE SAVEPOINT ${savepointName}`);
    return result;
  } catch (error) {
    await queryWithClient(client, `ROLLBACK TO SAVEPOINT ${savepointName}`);
    await queryWithClient(client, `RELEASE SAVEPOINT ${savepointName}`);
    throw error;
  }
}
