import { readFileSync } from 'node:fs';
import assert from 'node:assert/strict';
import { setTimeout as delay } from 'node:timers/promises';

const origin = 'http://127.0.0.1:' + (process.env.GRAFANA_PORT ?? 3301);
const admin = readFileSync(new URL('secrets/grafana', import.meta.url), 'utf8').trim();
const headers = { Authorization: 'Basic ' + Buffer.from('admin:' + admin).toString('base64') };
async function get(path) {
  const response = await fetch(origin + '/api/' + path, {
    headers,
    redirect: 'error',
    signal: AbortSignal.timeout(10000),
  });
  assert.equal(response.status, 200);
  return response.json();
}
const { dashboard } = await get('dashboards/uid/wallet');
assert.ok(dashboard.panels.length >= 9);
const query = async expr =>
  (await get('datasources/proxy/uid/payflow/api/v1/query?query=' + encodeURIComponent(expr))).data
    .result;
const deadline = Date.now() + 120000;
while (Date.now() < deadline) {
  const targets = await query('up == 1');
  if (
    targets.length === 4 &&
    (await query('payflow_worker_ready == 1')).length === 3 &&
    (await query('payflow_outbox_pending == 0')).length === 1
  )
    break;
  await delay(3000);
}
assert.equal((await query('up == 1')).length, 4);
assert.equal((await query('payflow_worker_ready == 1')).length, 3);
assert.equal((await query('payflow_reconciliation_issues == 0')).length, 1);
assert.equal((await query('payflow_outbox_pending == 0')).length, 1);
for (const { targets, title } of dashboard.panels) {
  const series = await query(targets[0].expr);
  assert.ok(series.length > 0, 'No series for ' + title);
  console.log(title, series.length, 'series');
}
console.log('Private dashboard, datasource, workers, drained outbox and all targets verified');
