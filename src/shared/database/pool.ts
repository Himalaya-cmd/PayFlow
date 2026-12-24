/**
 * PayFlow Database Connection Pool
 *
 * Reusable pg.Pool configured from environment.
 * Provides query helpers and health check.
 */

import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { config } from '../config/index.js';
import { logger } from '../logging/index.js';

/**
 * Database pool configuration interface.
 * Allows overriding for testing.
 */
export interface PoolConfig {
  host: string;
  port: number;
  database: string;
  user: string;
  password: string;
  max?: number;
  min?: number;
  idleTimeoutMillis?: number;
  connectionTimeoutMillis?: number;
}

/**
 * Global connection pool instance.
 * Initialized lazily on first use.
 */
let pool: Pool | null = null;
let poolConfig: PoolConfig | null = null;

/**
 * Initialize the connection pool.
 * Call once at application startup.
 * Optionally pass a config object (useful for testing).
 */
export function initializePool(customConfig?: PoolConfig): Pool {
  if (pool) {
    logger.warn('Database pool already initialized');
    return pool;
  }

  // Use provided config or fall back to environment config
  const cfg = customConfig ?? {
    host: config.database.host,
    port: config.database.port,
    database: config.database.name,
    user: config.database.user,
    password: config.database.password,
    max: 20,
    min: config.nodeEnv === 'test' ? 0 : 2,
    idleTimeoutMillis: 30000,
    connectionTimeoutMillis: 5000,
  };

  poolConfig = cfg;
  pool = new Pool({
    host: cfg.host,
    port: cfg.port,
    database: cfg.database,
    user: cfg.user,
    password: cfg.password,
    max: cfg.max ?? 20,
    min: cfg.min ?? (config.nodeEnv === 'test' ? 0 : 2),
    idleTimeoutMillis: cfg.idleTimeoutMillis ?? 30000,
    connectionTimeoutMillis: cfg.connectionTimeoutMillis ?? 5000,
  });

  pool.on('error', (err) => {
    logger.error({ err }, 'Unexpected database pool error');
  });

  pool.on('connect', () => {
    logger.debug('New database connection established');
  });

  logger.info(
    { host: cfg.host, port: cfg.port, database: cfg.database },
    'Database pool initialized'
  );

  return pool;
}

/**
 * Get the pool instance, initializing if needed.
 */
export function getPool(): Pool {
  if (!pool) {
    return initializePool();
  }
  return pool;
}

/**
 * Reset the pool (mainly for testing).
 * Closes existing pool and clears config.
 */
export async function resetPool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    poolConfig = null;
  }
}

/**
 * Execute a simple query on the pool.
 * Acquires and releases a connection automatically.
 */
export async function query<T extends QueryResultRow = Record<string, unknown>>(
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const pool = getPool();
  const start = Date.now();
  try {
    const result = await pool.query<T>(text, params);
    const duration = Date.now() - start;
    logger.debug({ query: text.substring(0, 100), duration, rows: result.rowCount }, 'Query executed');
    return result;
  } catch (error) {
    const duration = Date.now() - start;
    logger.error({ query: text.substring(0, 100), duration, error }, 'Query failed');
    throw error;
  }
}

/**
 * Execute a query within a transaction.
 * Uses the provided client (must be from pool.connect()).
 */
export async function queryWithClient<T extends QueryResultRow = Record<string, unknown>>(
  client: PoolClient,
  text: string,
  params?: unknown[]
): Promise<QueryResult<T>> {
  const start = Date.now();
  try {
    const result = await client.query<T>(text, params);
    const duration = Date.now() - start;
    logger.debug({ query: text.substring(0, 100), duration, rows: result.rowCount }, 'Query executed (tx)');
    return result;
  } catch (error) {
    const duration = Date.now() - start;
    logger.error({ query: text.substring(0, 100), duration, error }, 'Query failed (tx)');
    throw error;
  }
}

/**
 * Health check: verify database connectivity.
 */
export async function healthCheck(): Promise<boolean> {
  try {
    const result = await query<{ health: number }>('SELECT 1 as health');
    return result.rows[0]?.health === 1;
  } catch {
    return false;
  }
}

/**
 * Close the pool gracefully.
 * Call on application shutdown.
 */
export async function closePool(): Promise<void> {
  if (pool) {
    await pool.end();
    pool = null;
    logger.info('Database pool closed');
  }
}

/**
 * Get pool statistics for monitoring.
 */
export function getPoolStats(): { total: number; idle: number; waiting: number } | null {
  if (!pool) return null;
  return {
    total: pool.totalCount,
    idle: pool.idleCount,
    waiting: pool.waitingCount,
  };
}