/**
 * PayFlow Migration Runner
 *
 * Applies version-controlled SQL migrations in order.
 * Tracks applied migrations in schema_migrations table.
 * Does NOT support automatic rollback in production (dangerous).
 */

import fs from 'fs';
import path from 'path';
import { query, queryWithClient, getPool, initializePool } from './pool.js';
import { logger } from '../logging/index.js';

// Resolve migrations directory relative to this file
const MIGRATIONS_DIR = path.resolve(__dirname, '..', '..', '..', 'migrations');

/**
 * Migration record from schema_migrations table.
 */
interface MigrationRecord {
  version: string;
  name: string;
  applied_at: Date;
}

/**
 * Ensure the schema_migrations table exists.
 */
async function ensureMigrationsTable(): Promise<void> {
  await query(`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      version VARCHAR(50) PRIMARY KEY,
      name VARCHAR(255) NOT NULL,
      applied_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    )
  `);
}

/**
 * Get list of already applied migrations.
 */
async function getAppliedMigrations(): Promise<Set<string>> {
  const result = await query<MigrationRecord>('SELECT version FROM schema_migrations ORDER BY version');
  return new Set(result.rows.map(r => r.version));
}

/**
 * Discover migration files in the migrations directory.
 * Files must be named: V{version}__{description}.sql
 * Example: V001__create_users_table.sql
 */
function discoverMigrations(migrationsDir: string): Array<{ version: string; name: string; path: string }> {
  const files = fs.readdirSync(migrationsDir)
    .filter(f => f.endsWith('.sql'))
    .sort(); // Lexicographic sort works for zero-padded versions

  return files.map(file => {
    const match = file.match(/^V(\d+)__(.+)\.sql$/);
    if (!match || !match[1] || !match[2]) {
      throw new Error(`Invalid migration filename: ${file}. Expected format: V{version}__{name}.sql`);
    }
    return {
      version: match[1],
      name: match[2].replace(/_/g, ' '),
      path: path.join(migrationsDir, file),
    };
  });
}

/**
 * Apply a single migration using a single dedicated client for the transaction.
 */
async function applyMigration(version: string, name: string, sql: string): Promise<void> {
  logger.info({ version, name }, 'Applying migration');

  const pool = getPool();
  const client = await pool.connect();

  try {
    // Begin transaction on this specific client
    await queryWithClient(client, 'BEGIN');

    // Execute migration SQL on the same client
    await queryWithClient(client, sql);

    // Record migration in schema_migrations on the same client
    await queryWithClient(
      client,
      'INSERT INTO schema_migrations (version, name) VALUES ($1, $2)',
      [version, name]
    );

    // Commit on the same client
    await queryWithClient(client, 'COMMIT');
    logger.info({ version, name }, 'Migration applied successfully');
  } catch (error) {
    // Rollback on the same client
    try {
      await queryWithClient(client, 'ROLLBACK');
    } catch (rollbackError) {
      logger.error({ rollbackError, originalError: error }, 'Rollback failed during migration');
    }
    logger.error({ version, name, error }, 'Migration failed, rolled back');
    throw error;
  } finally {
    // Always release the client back to the pool
    client.release();
  }
}

/**
 * Run all pending migrations.
 * This is the main entry point for migrations.
 */
export async function runMigrations(migrationsDir?: string): Promise<void> {
  const dir = migrationsDir || MIGRATIONS_DIR;

  if (!fs.existsSync(dir)) {
    logger.warn({ dir }, 'Migrations directory does not exist, skipping');
    return;
  }

  // Initialize pool if not already done
  initializePool();

  // Ensure tracking table exists
  await ensureMigrationsTable();

  // Discover migrations
  const migrations = discoverMigrations(dir);
  const applied = await getAppliedMigrations();

  // Filter pending migrations
  const pending = migrations.filter(m => !applied.has(m.version));

  if (pending.length === 0) {
    logger.info('No pending migrations');
    return;
  }

  logger.info({ count: pending.length }, 'Running pending migrations');

  for (const migration of pending) {
    const sql = fs.readFileSync(migration.path, 'utf-8');
    await applyMigration(migration.version, migration.name, sql);
  }

  logger.info({ applied: pending.length }, 'All migrations completed');
}

/**
 * Get migration status (applied vs pending).
 */
export async function getMigrationStatus(migrationsDir?: string): Promise<{
  applied: MigrationRecord[];
  pending: Array<{ version: string; name: string }>;
}> {
  const dir = migrationsDir || MIGRATIONS_DIR;
  initializePool();
  await ensureMigrationsTable();

  const applied = await query<MigrationRecord>(
    'SELECT version, name, applied_at FROM schema_migrations ORDER BY version'
  );

  const migrations = discoverMigrations(dir);
  const appliedVersions = new Set(applied.rows.map(r => r.version));
  const pending = migrations.filter(m => !appliedVersions.has(m.version));

  return {
    applied: applied.rows,
    pending: pending.map(m => ({ version: m.version, name: m.name })),
  };
}

/**
 * DANGEROUS: Rollback a migration by version.
 *
 * WARNING: This is NOT safe for production use!
 * - Data loss is likely
 * - No automatic down migration - you must provide the rollback SQL
 * - Breaks audit trail
 * - Can leave database in inconsistent state
 *
 * Only use in development with full understanding of consequences.
 * In production, create a new "forward" migration to fix issues.
 */
export async function rollbackMigration(version: string, rollbackSql: string): Promise<void> {
  logger.warn({ version }, 'DANGEROUS: Rolling back migration - NOT recommended for production');

  initializePool();
  const pool = getPool();
  const client = await pool.connect();

  try {
    await queryWithClient(client, 'BEGIN');
    await queryWithClient(client, rollbackSql);
    await queryWithClient(client, 'DELETE FROM schema_migrations WHERE version = $1', [version]);
    await queryWithClient(client, 'COMMIT');
    logger.warn({ version }, 'Migration rolled back');
  } catch (error) {
    try {
      await queryWithClient(client, 'ROLLBACK');
    } catch (rollbackError) {
      logger.error({ rollbackError, originalError: error }, 'Rollback failed during migration rollback');
    }
    logger.error({ version, error }, 'Rollback failed');
    throw error;
  } finally {
    client.release();
  }
}