import { FlaskConical } from 'lucide-react';
import { date } from './model';
type Sample = {
  name: string;
  requests: number;
  outcomes: Record<string, number>;
  payments: number;
  entries: number;
  latencyMs: { p50: number; p95: number; p99: number };
  observedBacklog: number;
  finalBacklog: number;
  publishRetries: number;
  issues: number;
};
type Benchmark = {
  mode: string;
  duration: string;
  vus: number;
  requests: number;
  rps: number;
  latency: Record<string, number>;
  outcomes: Record<string, number>;
  errorRate: number;
  issues: number;
  resources: { at: number; stats: string }[];
};
export type LabData = {
  recordedAt: string;
  finishedAt?: string;
  host: { cpu: string; threads: number; docker: string };
  scenarios: Sample[];
  benchmarks: Benchmark[];
};
export function Lab({ data }: { data: LabData | null }) {
  return (
    <section className="rounded-3xl p-6 bg-slate-950 text-slate-100 min-w-0">
      <div className="flex gap-3 items-center">
        <FlaskConical aria-hidden="true" color="#5eead4" />
        <h2 className="!text-white">Payment Reliability Lab</h2>
      </div>
      {!data ? (
        <p className="mt-4">
          No validated local report yet. Run the isolated driver from the rehearsal terminal.
        </p>
      ) : (
        <>
          <p className="text-sm text-slate-300 mt-3">
            {date(data.recordedAt)} · {data.finishedAt ? 'Completed' : 'Partial report'} ·{' '}
            {data.host.cpu} · Docker {data.host.docker}
          </p>
          <div
            className="overflow-auto mt-5"
            role="region"
            aria-label="Reliability measurements"
            tabIndex={0}
          >
            <table className="w-full text-[0.8125rem] text-left whitespace-nowrap">
              <thead className="text-teal-200">
                <tr>
                  {[
                    'Scenario',
                    'Requests',
                    'Outcomes',
                    'Postings',
                    'p50 / p95 / p99 ms',
                    'Queue → final',
                    'Retries',
                    'Issues',
                  ].map(t => (
                    <th className="px-2 py-2" key={t}>
                      {t}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {data.scenarios.map(r => (
                  <tr key={r.name} className="border-t border-slate-700">
                    {[
                      r.name,
                      r.requests,
                      Object.entries(r.outcomes)
                        .map(([s, n]) => n + ' × ' + s)
                        .join(' · '),
                      r.payments + ' tx / ' + r.entries + ' entries',
                      [r.latencyMs.p50, r.latencyMs.p95, r.latencyMs.p99].join(' / '),
                      r.observedBacklog + ' → ' + r.finalBacklog,
                      r.publishRetries,
                      r.issues,
                    ].map((v, i) => (
                      <td key={i} className="px-2 py-3">
                        {v}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <div className="grid md:grid-cols-2 gap-4 mt-5">
            {data.benchmarks.map(b => (
              <article key={b.mode} className="min-w-0 rounded-2xl bg-slate-800 p-5">
                <strong>{b.mode}</strong>
                <p className="text-2xl font-bold text-teal-200 my-2">{b.rps.toFixed(2)} req/s</p>
                <p>
                  {b.requests} requests · {b.vus} VUs · {b.duration} ·{' '}
                  {(100 * b.errorRate).toFixed(2)}% infrastructure errors
                </p>
                <p className="mt-2 text-sm">
                  {Object.entries(b.outcomes)
                    .map(([s, n]) => n + ' ' + s)
                    .join(' · ')}
                </p>
                <details className="mt-4">
                  <summary className="cursor-pointer">Latency and container samples</summary>
                  <pre className="text-xs whitespace-pre-wrap break-words">
                    {JSON.stringify({ latencyMs: b.latency, samples: b.resources }, null, 2)}
                  </pre>
                </details>
              </article>
            ))}
          </div>
          <p className="text-xs mt-5 text-slate-300">
            Local simulation only. Latencies include business denials. Queue samples may miss peaks.
            Retries count additional publish attempts. Issues come from reconciliation.
          </p>
        </>
      )}
    </section>
  );
}
