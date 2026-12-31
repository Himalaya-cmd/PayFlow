import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { closePool, query } from '../shared/database/index.js';
import { logger } from '../shared/logging/index.js';
import { monitor, workerState } from '../shared/metrics.js';
async function run() {
  const seconds = z.coerce
    .number()
    .int()
    .min(5)
    .max(3600)
    .default(60)
    .parse(process.env['RECONCILE_SECONDS']);
  const server = monitor('reconcile');
  const once = process.argv.includes('--once');
  const signal = new AbortController();
  const stop = () => signal.abort();
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  do {
    try {
      const count = (await query<{ issues: string }>('SELECT reconcile_now() AS issues')).rows[0]!
        .issues;
      workerState(true, true);
      if (count !== '0') {
        if (once) process.exitCode = 2;
        logger.error({ issues: count }, 'Reconciliation discrepancies require investigation');
      }
    } catch {
      if (once) process.exitCode = 1;
      workerState(false);
      logger.error('Reconciliation failed');
    }
    if (once) break;
    await sleep(seconds * 1000, undefined, { signal: signal.signal }).catch(() => undefined);
  } while (!signal.signal.aborted);
  server?.close();
}
void run()
  .catch(() => {
    process.exitCode = 1;
  })
  .finally(closePool);
