import { expect, it } from 'vitest';
import { workerState, exposition } from '../src/shared/metrics.js';

it('reports consumer lifecycle and durable progress separately', async () => {
  workerState(true, true);
  const running = await exposition('notifications');
  expect(running).toContain('payflow_worker_ready 1');
  expect(running).toMatch(/payflow_worker_last_progress_seconds [1-9]/);
  workerState(false);
  const retrying = await exposition('notifications');
  expect(retrying).toContain('payflow_worker_failures_total 1');
  expect(retrying).toContain('payflow_worker_ready 0');
});
