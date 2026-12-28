import { it, expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { exposition } from '../src/shared/metrics.js';
import { withTransaction } from '../src/shared/database/index.js';

it('keeps exporter off the public router and bounds labels even on errors', async () => {
  const api = createApp();
  await request(api).get('/ready').expect(200);
  await request(api).get('/metrics').expect(404);
  await request(api).get('/api/v1/transfers/private-reference?token=secret-probe').expect(401);
  await withTransaction(async client => client.query('SELECT 1'));
  await expect(
    withTransaction(async () => {
      throw Error('private-reference');
    })
  ).rejects.toThrow();
  const data = await exposition('outbox');
  expect(data).toContain('payflow_outbox_pending 0');
  expect(data).toMatch(/payflow_http_requests_total\{status="4xx"\} [2-9]/);
  expect(data).toContain('payflow_http_duration_seconds_bucket{le="+Inf"}');
  for (const outcome of ['commit', 'rollback']) {
    expect(data).toMatch(
      new RegExp('payflow_db_transactions_total\\{result="' + outcome + '"\\} [1-9]')
    );
  }
  expect(data).not.toMatch(/private-reference|secret-probe|api\/v1|@/);
});
