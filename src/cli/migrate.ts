/**
 * PayFlow Migration CLI
 *
 * Usage:
 *   npx tsx src/cli/migrate.ts up       # Run pending migrations
 *   npx tsx src/cli/migrate.ts status   # Show migration status
 */

import { runMigrations, getMigrationStatus } from '../shared/database/migrate.js';
import { closePool } from '../shared/database/pool.js';
import { logger } from '../shared/logging/index.js';

import { readFile } from 'node:fs/promises';
import { query } from '../shared/database/pool.js';

async function main(): Promise<void> {
  const command = process.argv[2];

  try {
    switch (command) {
      case 'up': {
        logger.info('Running migrations...');
        await runMigrations();
        if (process.env['APPLY_RUNTIME_GRANTS'] === '1') {
          await query(await readFile('grants.sql', 'utf8'));
        }
        logger.info('Migrations completed');
        break;
      }
      case 'status': {
        const status = await getMigrationStatus();
        console.log('\n=== Migration Status ===\n');
        console.log('Applied:');
        for (const m of status.applied) {
          console.log(`  V${m.version} - ${m.name} (${m.applied_at.toISOString()})`);
        }
        console.log('\nPending:');
        for (const m of status.pending) {
          console.log(`  V${m.version} - ${m.name}`);
        }
        if (status.applied.length === 0 && status.pending.length === 0) {
          console.log('  (none)');
        }
        console.log('');
        break;
      }
      default: {
        console.log('Usage: npx tsx src/cli/migrate.ts [up|status]');
        process.exitCode = 1;
      }
    }
  } catch {
    logger.error('Migration failed');
    process.exitCode = 1;
  } finally {
    await closePool();
  }
}

void main();
