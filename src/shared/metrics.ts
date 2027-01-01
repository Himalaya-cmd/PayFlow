import { createServer } from 'node:http';
import { redisStats } from './redis.js';
import type { RequestHandler } from 'express';
import { getPoolStats, query } from './database/pool.js';

// Fixed buckets and outcome sets bound memory even under arbitrary request paths.
const buckets = [0.01, 0.05, 0.1, 0.25, 0.5, 1, 2.5, 5, 10, 30, Infinity];
const counts = buckets.map(() => 0);
const outcomes = { commit: 0, rollback: 0, unknown: 0, unavailable: 0 };
const statuses = new Map<number, number>();
let elapsed = 0;
let requests = 0;
let connected = false;
let failures = 0;
let lastProgress = 0;
let consumerRecoveries = 0;
export function consumerRecovery() {
  consumerRecoveries++;
  connected = false;
}

export function transaction(result: keyof typeof outcomes) {
  outcomes[result]++;
}

export function workerState(available: boolean, progress = false) {
  connected = available;
  if (!available) failures++;
  if (progress) lastProgress = Math.floor(Date.now() / 1000);
}

export const observe: RequestHandler = (_request, response, next) => {
  const start = performance.now();
  const finish = () => {
    const seconds = (performance.now() - start) / 1000;
    const group = response.writableFinished ? Math.floor(response.statusCode / 100) : 0;
    statuses.set(group, (statuses.get(group) ?? 0) + 1);
    elapsed += seconds;
    requests++;
    buckets.forEach((limit, i) => {
      if (seconds <= limit) counts[i] = (counts[i] ?? 0) + 1;
    });
  };
  response.once('close', finish);
  next();
};

export async function exposition(role: string) {
  const pool = getPoolStats();
  const lines = [
    '# TYPE payflow_http_requests_total counter',
    ...[0, 1, 2, 3, 4, 5].map(
      group =>
        `payflow_http_requests_total{status="${group ? group + 'xx' : 'aborted'}"} ${statuses.get(group) ?? 0}`
    ),
    '# TYPE payflow_http_duration_seconds histogram',
    ...buckets.map(
      (le, i) =>
        `payflow_http_duration_seconds_bucket{le="${isFinite(le) ? le : '+Inf'}"} ${counts[i]}`
    ),
    'payflow_http_duration_seconds_count ' + requests,
    'payflow_http_duration_seconds_sum ' + elapsed,
    '# TYPE payflow_db_transactions_total counter',
    ...Object.entries(outcomes).map(
      ([result, count]) => `payflow_db_transactions_total{result="${result}"} ${count}`
    ),
    'payflow_pool_busy ' + ((pool?.total ?? 0) - (pool?.idle ?? 0)),
    'payflow_pool_limit 20',
    'payflow_pool_waiting ' + (pool?.waiting ?? 0),
  ];
  if (role === 'api')
    lines.push(
      ...Object.entries(redisStats).map(
        ([name, value]) => 'payflow_redis_' + name + '_total ' + value
      )
    );
  if (role === 'reconcile') {
    const run = (
      await query<{ issues: string; stamp: string }>(
        'SELECT issues,extract(epoch FROM checked_at) AS stamp FROM reconciliation_runs ORDER BY checked_at DESC LIMIT 1'
      )
    ).rows[0];
    lines.push(
      'payflow_reconciliation_issues ' + (run?.issues ?? 0),
      'payflow_reconciliation_last_seconds ' + (run?.stamp ?? 0)
    );
  }
  if (role !== 'api') {
    lines.push(
      'payflow_worker_ready ' + Number(connected),
      'payflow_worker_failures_total ' + failures,
      'payflow_worker_last_progress_seconds ' + lastProgress
    );
  }
  if (role === 'notifications') {
    lines.push('payflow_consumer_recoveries_total ' + consumerRecoveries);
  }
  if (role === 'outbox') {
    const result = await query<{ pending: string; age: string }>(`SELECT count(*) pending,
      greatest(0,extract(epoch FROM now()-min(occurred_at))) age
      FROM payment_outbox WHERE published_at IS NULL`);
    lines.push(
      'payflow_outbox_pending ' + result.rows[0]!.pending,
      'payflow_outbox_oldest_seconds ' + result.rows[0]!.age
    );
  }
  return lines.join('\n') + '\n';
}

// Only enabled by the operator. Never attach the exporter to the Express router.
export function monitor(role: 'api' | 'outbox' | 'notifications' | 'reconcile') {
  const port = Number(process.env['METRICS_PORT']);
  if (!port) return;
  const server = createServer((req, res) => {
    if (req.url !== '/metrics' || req.method !== 'GET') {
      res.writeHead(404).end();
      return;
    }
    void exposition(role)
      .then(body => {
        res
          .writeHead(200, { 'Content-Type': 'text/plain; version=0.0.4; charset=utf-8' })
          .end(body);
      })
      .catch(() => res.writeHead(503).end());
  });
  server.listen(port, process.env['METRICS_HOST'] ?? '127.0.0.1');
  return server;
}
