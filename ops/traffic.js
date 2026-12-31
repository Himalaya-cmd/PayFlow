import http from 'k6/http';
import { check, sleep } from 'k6';
import exec from 'k6/execution';
import { Counter } from 'k6/metrics';

const clients = JSON.parse(__ENV.ACTORS);
const duration = __ENV.SOAK === '1' ? '5m' : '30s';
const counts = new Counter('responses');
const labels = ['paid', 'business', 'throttled', 'infrastructure'];
export const options = {
  scenarios: { traffic: { executor: 'constant-vus', vus: 8, duration, gracefulStop: '20s' } },
  thresholds: {
    checks: ['rate==1'],
    ...Object.fromEntries(
      labels.map(label => [
        'responses{kind:' + label + '}',
        [label === 'infrastructure' ? 'count==0' : 'count>=0'],
      ])
    ),
  },
  systemTags: ['method', 'status', 'name', 'scenario'],
  summaryTrendStats: ['avg', 'med', 'p(95)', 'p(99)', 'max'],
};
export default function () {
  const actor = clients[(exec.vu.idInTest - 1) % clients.length];
  const r = http.post(
    'http://api:3000/api/v1/transfers',
    JSON.stringify({
      amountPaise: 5,
      toWalletId: actor.destination,
      idempotencyKey: __ENV.RUN + '-' + exec.scenario.iterationInTest,
    }),
    {
      headers: { Authorization: 'Bearer ' + actor.access, 'Content-Type': 'application/json' },
      timeout: '15s',
      responseCallback: http.expectedStatuses(201, 422, 429),
    }
  );
  const kind =
    r.status === 201
      ? 'paid'
      : r.status === 422
        ? 'business'
        : r.status === 429
          ? 'throttled'
          : 'infrastructure';
  counts.add(1, { kind });
  check(r, { 'business or throttle response': () => kind !== 'infrastructure' });
  sleep(0.08);
}
export function handleSummary({ metrics: m }) {
  const outcomes = Object.fromEntries(
    labels.map(label => [label, m['responses{kind:' + label + '}'].values.count])
  );
  return {
    stdout:
      JSON.stringify({
        duration,
        vus: 8,
        outcomes,
        requests: m.http_reqs.values.count,
        rps: m.http_reqs.values.rate,
        latency: m.http_req_duration.values,
        errorRate: m.http_req_failed.values.rate,
      }) + '\n',
  };
}
