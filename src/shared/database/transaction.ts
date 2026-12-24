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
  const client: PoolClient = await pool.connect();

  let transactionStarted = false;
  let originalError: Error | null = null;

  try {
    // Begin transaction
    await queryWithClient(client, 'BEGIN');
    transactionStarted = true;

    // Execute the callback
    const result = await callback(client);

    // Commit on success
    await queryWithClient(client, 'COMMIT');
    logger.debug('Transaction committed');

    return result;
  } catch (error) {
    originalError = error as Error;
    logger.debug({ error: originalError.message }, 'Transaction error, rolling back');

    // Attempt rollback
    if (transactionStarted) {
      try {
        await queryWithClient(client, 'ROLLBACK');
        logger.debug('Transaction rolled back');
      } catch (rollbackError) {
        // Rollback failed - log but don't mask original error
        logger.error({ rollbackError, originalError: originalError.message }, 'Rollback failed');
        // Attach rollback error to original for debugging
        (originalError as Error & { rollbackError?: unknown }).rollbackError = rollbackError;
      }
    }

    throw originalError;
  } finally {
    // Always release the client back to the pool
    client.release();
    logger.debug('Transaction client released');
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
  await queryWithClient(client, `SAVEPOINT ${savepointName}`);
  try {
    const result = await callback(client);
    await queryWithClient(client, `RELEASE SAVEPOINT ${savepointName}`);
    return result;
  } catch (error) {
    await queryWithClient(client, `ROLLBACK TO SAVEPOINT ${savepointName}`);
    throw error;
  }
}