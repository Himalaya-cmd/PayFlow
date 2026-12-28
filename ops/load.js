import http from 'k6/http';
import { check } from 'k6';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';
const mode = __ENV.CASE;
const profiles = {
  baseline: [1, 40],
  parallel: [6, 12],
  retry: [6, 12],
  spend: [6, 6],
  policy: [1, 24],
};
const [vus, iterations] = profiles[mode];
const counts = new Counter('decisions');
const expected = {
  baseline: [40, 0, 0, 0],
  parallel: [0, 12, 0, 0],
  retry: [0, 12, 0, 0],
  spend: [0, 1, 5, 0],
  policy: [0, 20, 2, 2],
}[mode];
const decisions = Object.fromEntries(
  [200, 201, 422, 429].map((code, i) => [
    'decisions{status:' + code + '}',
    ['count==' + expected[i]],
  ])
);
export const options = {
  scenarios: { exercise: { executor: 'shared-iterations', vus, iterations, maxDuration: '90s' } },
  discardResponseBodies: true,
  thresholds: { checks: ['rate==1'], iterations: ['count==' + iterations], ...decisions },
  systemTags: ['method', 'status', 'name', 'scenario'],
  summaryTrendStats: ['avg', 'p(95)', 'max'],
};
export default function () {
  const i = exec.scenario.iterationInTest;
  const read = mode === 'baseline';
  const key = mode === 'retry' ? 'same' : 'attempt-' + i;
  const body = JSON.stringify({
    idempotencyKey: key,
    toWalletId: __ENV.DEST,
    amountPaise: mode === 'spend' ? 750 : 10,
  });
  const url = 'http://api:3000/api/v1/';
  const headers = { 'Content-Type': 'application/json', Authorization: 'Bearer ' + __ENV.ACCESS };
  const r = read
    ? http.get(url + 'wallet', { headers })
    : http.post(url + 'transfers', body, {
        headers,
        responseCallback: http.expectedStatuses(201, 422, 429),
      });
  counts.add(1, { status: String(r.status) });
  check(r, {
    'expected business response': () =>
      read
        ? r.status === 200
        : mode === 'spend'
          ? [201, 422].includes(r.status)
          : mode === 'policy'
            ? [201, 422, 429].includes(r.status)
            : r.status === 201,
  });
}
export function handleSummary(data) {
  const m = data.metrics;
  const statuses = {};
  for (const [key, value] of Object.entries(m))
    if (key.startsWith('decisions{')) statuses[key] = value.values.count;
  return {
    stdout:
      JSON.stringify({
        mode,
        requests: m.http_reqs.values.count,
        rps: m.http_reqs.values.rate,
        latency_ms: m.http_req_duration.values,
        checks: m.checks.values,
        statuses,
      }) + '\n',
  };
}
