import { useQuery } from '@tanstack/react-query';
import { Lab, type LabData } from './Lab';
import { useState } from 'react';
import { z } from 'zod';
import { Link } from 'react-router-dom';
import { api, explain } from './api';
import { Alert, Loading } from './shared';
import { inr, date } from './model';

type Investigation = {
  transaction_id: string | null;
  event_id: string | null;
  amount: string;
  state: string;
  failure_code: string | null;
  rule: string | null;
  prior_payments: number | null;
  prior_failures: number | null;
  prior_paise: string | null;
  attempts: number | null;
  published_at: string | null;
  notified_at: string | null;
  created_at: string;
};
type Dead = { target: string | null; reason: string; action: string; failed_at: string };
type Report = {
  lab?: LabData | null;
  health: {
    missing: string;
    backlog: string;
    merchant_pending: string;
    last_notification: string | null;
  };
  payments: Investigation[];
  dead: Dead[];
  canReplay: boolean;
  runs: { id: string; checked_at: string; issues: string; details: unknown[]; totals: unknown[] }[];
  audit: { id: string; actor: string; action: string; occurred_at: string; target: string }[];
};
export function OperatorLink() {
  const access = useQuery({
    queryKey: ['access'],
    queryFn: () => api<{ operator: boolean }>('/access'),
  });
  return access.data?.operator ? (
    <Link className="textBtn ml-4" to="/operator">
      Operations
    </Link>
  ) : null;
}
export function Operator() {
  const [id, setId] = useState('');
  const [invalid, setInvalid] = useState(false);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const report = useQuery({
    queryKey: ['operator', id],
    queryFn: () => api<Report>('/operator' + (id ? '?id=' + encodeURIComponent(id) : '')),
    refetchInterval: 15000,
  });
  async function replay(dead: Dead) {
    if (!window.confirm('Retry this delivery using the original database record?')) return;
    setError('');
    setBusy(true);
    try {
      await api('/operator/replay', 'POST', { target: dead.target, action: dead.action });
      await report.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }
  const data = report.data;
  if (report.error)
    return (
      <section>
        <Alert text={explain(report.error)} />
        <button className="textBtn" onClick={() => report.refetch()}>
          Retry report
        </button>
        {id && (
          <button className="textBtn ml-4" onClick={() => setId('')}>
            Show recent payments
          </button>
        )}
      </section>
    );
  if (!data) return <Loading />;
  return (
    <section className="grid gap-5">
      <div className="between">
        <h1>Operations</h1>
        <button className="textBtn" onClick={() => report.refetch()}>
          Refresh now
        </button>
      </div>
      {data.lab !== undefined && <Lab data={data.lab} />}
      <div className="grid sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {Object.entries({
          'Outbox backlog': data.health.backlog,
          'Awaiting consumer': data.health.missing,
          'Merchant queue': data.health.merchant_pending,
          'Reconciliation issues': data.runs[0]?.issues ?? 'No run',
        }).map(([label, value]) => (
          <div key={label} className="panel">
            <p className="sub">{label}</p>
            <h2>{value}</h2>
          </div>
        ))}
      </div>
      <p className="sub">
        Last notification{' '}
        {data.health.last_notification ? date(data.health.last_notification) : 'unavailable'} ·
        Queue counts cached for up to 3 seconds
      </p>
      <div className="grid lg:grid-cols-2 gap-5 items-start">
        <article className="panel grid gap-3 min-w-0">
          <h2>Payment investigation</h2>
          <form
            key={id}
            className="flex flex-wrap gap-2"
            onSubmit={e => {
              e.preventDefault();
              const value = String(new FormData(e.currentTarget).get('id')).trim();
              if (value && !z.string().uuid().safeParse(value).success) {
                setInvalid(true);
                return;
              }
              setInvalid(false);
              setId(value);
            }}
          >
            <input
              name="id"
              className="min-w-0 flex-1"
              defaultValue={id}
              aria-invalid={invalid}
              onChange={() => setInvalid(false)}
              aria-label="Transaction ID"
              placeholder="Transaction ID or blank for recent"
            />
            <button className="primary">Search</button>
          </form>
          {invalid && (
            <Alert text="Enter a valid transaction ID or leave it blank for recent payments." />
          )}
          {id && (
            <button className="textBtn" onClick={() => setId('')}>
              Show recent payments
            </button>
          )}
          {!data.payments.length && <p>No matching attempts.</p>}
          {data.payments.map((p, i) => (
            <details
              key={p.transaction_id ?? i}
              className="border-t border-slate-200 py-3 break-words"
            >
              <summary className="cursor-pointer">
                {inr(Number(p.amount))} · {p.state} · {p.rule ?? 'No risk check'}
                <span className="meta">{date(p.created_at)}</span>
              </summary>
              <div className="grid gap-2 py-2 text-sm">
                <p>{p.transaction_id ?? p.failure_code ?? 'Awaiting decision'}</p>
                {p.rule && (
                  <p>
                    Prior window · {p.prior_payments} payments · {p.prior_failures} failures ·{' '}
                    {p.prior_paise} paise
                  </p>
                )}
                {p.event_id && (
                  <>
                    <p>
                      Outbox attempts {p.attempts} · {p.published_at ? 'Published' : 'Queued'}
                    </p>
                    <p>Receipt {p.notified_at ? date(p.notified_at) : 'awaited'}</p>
                  </>
                )}
              </div>
            </details>
          ))}
        </article>
        <div className="grid gap-5 min-w-0">
          <article className="panel">
            <h2>Reconciliation</h2>
            {!data.runs.length && <p>Waiting for the first scheduled check.</p>}
            {data.runs.map(run => (
              <details className="my-3" key={run.id}>
                <summary className="cursor-pointer">
                  {date(run.checked_at)} · {run.issues} issues
                </summary>
                <pre className="whitespace-pre-wrap break-all text-xs">
                  {JSON.stringify({ totals: run.totals, discrepancies: run.details }, null, 2)}
                </pre>
              </details>
            ))}
          </article>
          <article className="panel break-all">
            <h2>Dead letters</h2>
            <Alert text={error} />
            {!data.dead.length && <p className="sub">No outstanding dead letters.</p>}
            {data.dead.map((d, i) => (
              <div key={i} className="my-4">
                <strong>{d.reason}</strong>
                <p>
                  {date(d.failed_at)} · {d.target ?? 'Unidentified'}
                </p>
                {data.canReplay &&
                  d.target &&
                  ['retries_exhausted', 'delivery_failed'].includes(d.reason) && (
                    <button className="textBtn" disabled={busy} onClick={() => replay(d)}>
                      Retry delivery
                    </button>
                  )}
              </div>
            ))}
          </article>
          <article className="panel break-all">
            <h2>Administrative activity</h2>
            {!data.audit.length && <p className="sub">No replays recorded.</p>}
            {data.audit.map(entry => (
              <div key={entry.id} className="my-3">
                <strong>{entry.action}</strong>
                <p>Operator {entry.actor}</p>
                <p>
                  {date(entry.occurred_at)} · {entry.target}
                </p>
              </div>
            ))}
          </article>
        </div>
      </div>
    </section>
  );
}
