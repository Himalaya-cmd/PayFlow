import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { ArrowUpRight, CheckCircle2, Clock3, Landmark, WalletCards, XCircle } from 'lucide-react';
import { CommandButton, Refund } from './Commands';
import { api } from './api';
import { inr, date, paise, short, type Transfer } from './model';
import { Loading, Trouble } from './shared';
import { useWallet } from './useWallet';

type Intent = {
  id: string;
  transactionId: string | null;
  scenario: string;
  amountPaise: number;
  status: 'failed' | 'pending' | 'completed';
  createdAt: string;
  resolvedAt: string | null;
};
const outcomes = [
  ['success', 'Approve', 'Move funds once'],
  ['duplicate', 'Deliver twice', 'Same event, one credit'],
  ['timeout', 'Timeout', 'Await signed confirmation'],
  ['failure', 'Decline', 'Keep the balance unchanged'],
] as const;

export function Funding() {
  const wallet = useWallet();
  const [scenario, select] = useState('success');
  const [input, set] = useState('');
  const amount = paise(input);
  const records = useQuery({
    queryKey: ['topups'],
    queryFn: () => api<Intent[]>('/operations/topups'),
    refetchInterval: 15000,
  });
  return (
    <section>
      <div className="titleRow">
        <h1>Add money</h1>
        <Link className="textBtn" to="/">
          Back to wallet
        </Link>
      </div>
      <div className="financeGrid">
        <section className="panel stack">
          <div className="between">
            <h2>Wallet top-up</h2>
            <WalletCards aria-hidden="true" />
          </div>
          <label>
            Top-up amount
            <input
              inputMode="decimal"
              placeholder="0.00"
              value={input}
              onChange={e => set(e.target.value)}
            />
          </label>
          {input && (!amount || amount > 1000000) && (
            <p role="alert">Choose ₹0.01 to ₹10,000 with up to two decimal places.</p>
          )}
          <div className="flex gap-2 flex-wrap">
            {[100, 500, 1000].map(v => (
              <button className="choice" key={v} onClick={() => set(String(v))}>
                ₹{v}
              </button>
            ))}
          </div>
          <fieldset>
            <legend className="font-bold">Simulated provider</legend>
            <div className="options">
              {outcomes.map(([key, name, description]) => (
                <label key={key}>
                  <input
                    type="radio"
                    name="simulation"
                    checked={scenario === key}
                    onChange={() => select(key)}
                  />
                  <strong>{name}</strong>
                  <small>{description}</small>
                </label>
              ))}
            </div>
          </fieldset>
          <div className="settlement">
            <Landmark aria-hidden="true" />
            <div>
              Simulator treasury to your wallet
              <p>Available now {wallet.data ? inr(wallet.data.balance) : '…'}</p>
            </div>
          </div>
          <CommandButton
            path="/operations/topups"
            terms={amount && amount <= 1000000 ? { amountPaise: amount, scenario } : null}
            label={
              amount && amount <= 1000000
                ? 'Simulate ' + inr(amount) + ' top-up'
                : 'Enter an amount'
            }
            onSuccess={() => set('')}
          />
        </section>
        <section className="panel">
          <div className="between">
            <h2>Top-up history</h2>
            <button className="textBtn" onClick={() => records.refetch()}>
              Refresh
            </button>
          </div>
          {records.error ? (
            <Trouble query={records} />
          ) : !records.data ? (
            <Loading />
          ) : records.data.length === 0 ? (
            <div className="empty">
              <Landmark />
              <strong>No top-ups yet</strong>
              <p>Try a provider outcome to see how settlement works.</p>
            </div>
          ) : (
            records.data.map(i => {
              const Icon =
                i.status === 'completed' ? CheckCircle2 : i.status === 'pending' ? Clock3 : XCircle;
              return (
                <details key={i.id} className="intentRow">
                  <summary>
                    <Icon className={i.status} />
                    <span className="grow">
                      <strong>{inr(i.amountPaise)}</strong>
                      <small>{date(i.createdAt)}</small>
                    </span>
                    <span className={'state ' + i.status}>{i.status}</span>
                  </summary>
                  <div className="stack py-4">
                    <p>
                      Intent {short(i.id)} · {i.scenario}
                    </p>
                    <p>
                      {i.status === 'pending'
                        ? 'The provider timed out. No posting yet. Refresh to check for a late event.'
                        : i.status === 'failed'
                          ? 'No funds moved. Start another top-up if you want to try again.'
                          : 'Settled ' + date(i.resolvedAt!)}
                    </p>
                    {i.transactionId && (
                      <Link className="textBtn" to={'/history/' + i.transactionId}>
                        View receipt <ArrowUpRight size={16} />
                      </Link>
                    )}
                  </div>
                </details>
              );
            })
          )}
        </section>
      </div>
    </section>
  );
}
type Returns = {
  canReturn: boolean;
  items: { transactionId: string; kind: string; amountPaise: number; createdAt: string }[];
};
export function Timeline({ tx }: { tx: Transfer }) {
  const q = useQuery({
    queryKey: ['returns', tx.transactionId],
    queryFn: () => api<Returns>('/operations/payments/' + tx.transactionId + '/returns'),
  });
  if (q.error) return <Trouble query={q} />;
  if (!q.data) return <Loading />;
  const used = q.data.items.reduce((v, r) => v + r.amountPaise, 0);
  return (
    <section className="timeline">
      <h2>Payment timeline</h2>
      <ol>
        <li>
          Payment created<small>{date(tx.createdAt)}</small>
        </li>
        {tx.completedAt && (
          <li>
            Ledger posted<small>{date(tx.completedAt)}</small>
          </li>
        )}
        {q.data.items.map(r => (
          <li key={r.transactionId}>
            <Link className="textBtn capitalize" to={'/history/' + r.transactionId}>
              {r.kind} · {inr(r.amountPaise)}
            </Link>
            <small>{date(r.createdAt)}</small>
          </li>
        ))}
      </ol>
      {used > 0 && (
        <strong>
          {used === tx.amountPaise ? 'Fully returned' : 'Partially returned'} · {inr(used)}
        </strong>
      )}
      {q.data.canReturn && used < tx.amountPaise && (
        <Refund
          key={tx.transactionId}
          id={tx.transactionId}
          remaining={tx.amountPaise - used}
          reversible={used === 0}
        />
      )}
    </section>
  );
}
