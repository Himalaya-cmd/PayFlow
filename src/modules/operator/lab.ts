import { readFile } from 'node:fs/promises';
import { z } from 'zod';

const count = z.number().int().nonnegative();
const totals = z.record(
  z.string().regex(/^(?:\d{3}|lost|paid|business|throttled|infrastructure)$/),
  count
);
const latency = z.number().nonnegative();
const report = z.object({
  recordedAt: z.iso.datetime(),
  finishedAt: z.iso.datetime().optional(),
  host: z.object({
    platform: z.string(),
    cpu: z.string(),
    threads: count,
    memory: count,
    docker: z.string(),
  }),
  scenarios: z
    .array(
      z.object({
        name: z.string(),
        requests: count,
        outcomes: totals,
        elapsedMs: latency,
        latencyMs: z.object({ p50: latency, p95: latency, p99: latency }),
        payments: count,
        entries: count,
        observedBacklog: count,
        finalBacklog: count,
        publishRetries: count,
        issues: count,
      })
    )
    .max(9),
  benchmarks: z
    .array(
      z.object({
        mode: z.string(),
        duration: z.string(),
        vus: count,
        requests: count,
        rps: latency,
        latency: z.record(z.string(), latency),
        outcomes: totals,
        errorRate: latency,
        entries: count,
        issues: count,
        retries: count,
        backlog: count,
        resources: z.array(z.object({ at: latency, stats: z.string() })),
      })
    )
    .max(2),
});
// Read-only mounted report. There is no Docker client or command endpoint in the API.
export async function labReport() {
  if (process.env['PAYFLOW_DISPOSABLE'] !== 'payflow-m6-drill') return;
  try {
    return report.parse(JSON.parse(await readFile('/lab/latest.json', 'utf8')));
  } catch {
    return null;
  }
}
