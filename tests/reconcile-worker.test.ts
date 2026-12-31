import { it, expect } from 'vitest';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { funded } from './transfer-fixtures.js';
import { query } from '../src/shared/database/index.js';

it('returns distinct one-shot statuses for a clean run, discrepancy and failed query', async () => {
  const database = process.env['DB_NAME'] ?? '';
  if (!/^payflow_test_[a-f0-9]{32}$/.test(database)) throw Error('unexpected test DB');
  const run = (name = database) =>
    promisify(execFile)(process.execPath, ['--import', 'tsx', 'src/cli/reconcile.ts', '--once'], {
      env: { ...process.env, DB_NAME: name, METRICS_PORT: '0' },
      timeout: 15000,
    });
  await run();
  const fixture = await funded(1);
  await query('UPDATE wallets SET balance=0 WHERE id=$1', [fixture.id]);
  await expect(run()).rejects.toMatchObject({ code: 2 });
  expect((await query('SELECT * FROM reconciliation_issues')).rowCount).toBe(1);
  await expect(run(database + '_absent')).rejects.toMatchObject({ code: 1 });
  expect((await query('SELECT issues FROM reconciliation_runs ORDER BY checked_at')).rows).toEqual([
    { issues: '0' },
    { issues: '1' },
  ]);
}, 60000);
