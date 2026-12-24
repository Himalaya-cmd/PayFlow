/**
 * PayFlow Migration Runner
 *
 * Applies version-controlled SQL migrations in order.
 * Tracks applied migrations in schema_migrations table.
 * Does NOT support automatic rollback in production (dangerous).
 */

import { withTransaction } from './transaction.js';
import fs from 'fs';
import path from 'path';
import { query, queryWithClient } from './pool.js';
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

  await withTransaction(async client => {
    await client.query(sql);
    await queryWithClient(client,
      'INSERT INTO schema_migrations (version, name) VALUES ($1, $2)', [version, name]);
  });
}

/**
 * Run all pending migrations.
 * This is the main entry point for migrations.
 */
export async function runMigrations(migrationsDir?: string): Promise<void> {
  const dir = migrationsDir || MIGRATIONS_DIR;


  // Initialize pool if not already done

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

  await withTransaction(async client => {
    await client.query(rollbackSql);
    const result = await client.query('DELETE FROM schema_migrations WHERE version = $1', [version]);
    if (!result.rowCount) throw new Error('Unknown migration version');
  });
}
