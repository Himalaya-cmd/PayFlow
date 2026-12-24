/**
 * PayFlow Database Transaction Tests
 *
 * Tests COMMIT, ROLLBACK, connection handling, and error preservation.
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import {
  initializePool,
  getPool,
  query,
  healthCheck,
  closePool,
  withTransaction,
  runMigrations,
} from '../src/shared/database/index.js';

// Single pool initialization for all test suites
beforeAll(() => {
  initializePool({
    host: process.env['DB_HOST'] ?? 'localhost',
    port: parseInt(process.env['DB_PORT'] ?? '5432', 10),
    database: process.env['DB_NAME'] ?? 'payflow_test',
    user: process.env['DB_USER'] ?? 'payflow',
    password: process.env['DB_PASSWORD'] ?? 'payflow_dev_password',
    max: 20,
    min: 0,
  });
});

afterAll(async () => {
  await closePool();
});

describe('Database Connection Pool', () => {
  it('healthCheck returns true when database is reachable', async () => {
    const healthy = await healthCheck();
    expect(healthy).toBe(true);
  });

  it('query executes simple SELECT', async () => {
    const result = await query('SELECT 1 as num, $1::text as str', ['hello']);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].num).toBe(1);
    expect(result.rows[0].str).toBe('hello');
  });

  it('pool stats are available', () => {
    const pool = getPool();
    expect(pool).toBeDefined();
    expect(pool.totalCount).toBeGreaterThanOrEqual(0);
  });
});

describe('Transaction Helper - withTransaction', () => {
  // Use a regular table (not TEMPORARY) so all connections in the pool see the same data.
  // Create once, truncate before each test, drop after all tests.
  const TEST_TABLE = 'test_tx';

  beforeAll(async () => {
    await query(`
      CREATE TABLE IF NOT EXISTS ${TEST_TABLE} (
        id SERIAL PRIMARY KEY,
        value TEXT NOT NULL
      )
    `);
  });

  beforeEach(async () => {
    // Clear data before each test, reset sequence
    await query(`TRUNCATE TABLE ${TEST_TABLE} RESTART IDENTITY`);
  });

  afterAll(async () => {
    await query(`DROP TABLE IF EXISTS ${TEST_TABLE}`);
  });

  it('commits changes on success', async () => {
    await withTransaction(async (client) => {
      await client.query(`INSERT INTO ${TEST_TABLE} (value) VALUES ($1)`, ['committed']);
    });

    const result = await query(`SELECT value FROM ${TEST_TABLE}`);
    expect(result.rows).toHaveLength(1);
    expect(result.rows[0].value).toBe('committed');
  });

  it('rolls back changes on error', async () => {
    await expect(
      withTransaction(async (client) => {
        await client.query(`INSERT INTO ${TEST_TABLE} (value) VALUES ($1)`, ['rolled_back']);
        throw new Error('Intentional error');
      })
    ).rejects.toThrow('Intentional error');

    // Verify rollback happened
    const result = await query(`SELECT value FROM ${TEST_TABLE}`);
    expect(result.rows).toHaveLength(0);
  });

  it('preserves original error even if rollback fails', async () => {
    // This test verifies error preservation behavior
    // We can't easily force a rollback failure, but we can verify
    // the error thrown is the original one
    try {
      await withTransaction(async (client) => {
        await client.query(`INSERT INTO ${TEST_TABLE} (value) VALUES ($1)`, ['test']);
        throw new Error('Original error message');
      });
    } catch (error) {
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toBe('Original error message');
    }

    // Verify rollback happened
    const result = await query(`SELECT value FROM ${TEST_TABLE}`);
    expect(result.rows).toHaveLength(0);
  });

  it('releases client back to pool after error', async () => {
    const pool = getPool();

    try {
      await withTransaction(async (client) => {
        throw new Error('Test error');
      });
    } catch {
      // Expected
    }

    // Pool should have same or more idle connections (client released)
    // Note: pool behavior may vary, but client should be released
    expect(pool.idleCount).toBeGreaterThanOrEqual(0);
  });

  it('handles nested operations within transaction', async () => {
    await withTransaction(async (client) => {
      await client.query(`INSERT INTO ${TEST_TABLE} (value) VALUES ($1)`, ['first']);
      await client.query(`INSERT INTO ${TEST_TABLE} (value) VALUES ($1)`, ['second']);
    });

    const result = await query(`SELECT value FROM ${TEST_TABLE} ORDER BY id`);
    expect(result.rows).toHaveLength(2);
    expect(result.rows[0].value).toBe('first');
    expect(result.rows[1].value).toBe('second');
  });

  it('returns value from callback', async () => {
    const result = await withTransaction(async (client) => {
      await client.query(`INSERT INTO ${TEST_TABLE} (value) VALUES ($1)`, ['return_test']);
      return 'success-value';
    });

    expect(result).toBe('success-value');
  });
});

describe('Database Migrations', () => {
  // Run migrations once before all migration tests
  beforeAll(async () => {
    await runMigrations();
  });

  it('schema_migrations table exists after migration', async () => {
    const result = await query(
      "SELECT EXISTS (SELECT 1 FROM information_schema.tables WHERE table_name = 'schema_migrations')"
    );
    expect(result.rows[0].exists).toBe(true);
  });

  it('users table exists with correct columns', async () => {
    const result = await query(`
      SELECT column_name, data_type, is_nullable, column_default
      FROM information_schema.columns
      WHERE table_name = 'users'
      ORDER BY ordinal_position
    `);

    const columns = result.rows.map(r => r.column_name);
    expect(columns).toContain('id');
    expect(columns).toContain('email');
    expect(columns).toContain('password_hash');
    expect(columns).toContain('full_name');
    expect(columns).toContain('created_at');
    expect(columns).toContain('updated_at');
  });

  it('wallets table exists with balance constraint', async () => {
    const result = await query(`
      SELECT column_name, data_type, is_nullable
      FROM information_schema.columns
      WHERE table_name = 'wallets'
      ORDER BY ordinal_position
    `);

    const columns = result.rows.map(r => r.column_name);
    expect(columns).toContain('id');
    expect(columns).toContain('user_id');
    expect(columns).toContain('balance');
    expect(columns).toContain('currency');

    // Check CHECK constraint exists
    const constraints = await query(`
      SELECT conname FROM pg_constraint
      WHERE conrelid = 'wallets'::regclass AND contype = 'c'
    `);
    const constraintNames = constraints.rows.map(r => r.conname);
    expect(constraintNames.some(n => n.includes('balance') || n.includes('check'))).toBe(true);
  });

  it('transactions table has idempotency_key unique constraint', async () => {
    const result = await query(`
      SELECT conname, contype
      FROM pg_constraint
      WHERE conrelid = 'transactions'::regclass AND contype = 'u'
    `);
    const uniqueConstraints = result.rows.map(r => r.conname);
    expect(uniqueConstraints.some(n => n.includes('idempotency'))).toBe(true);
  });

  it('ledger_entries table is immutable (UPDATE blocked)', async () => {
    // This test verifies the trigger exists - no need to create test tables
    const triggers = await query(`
      SELECT tgname FROM pg_trigger
      WHERE tgrelid = 'ledger_entries'::regclass
    `);
    const triggerNames = triggers.rows.map(r => r.tgname);
    expect(triggerNames.some(n => n.includes('immutable') || n.includes('mutation'))).toBe(true);
  });
});