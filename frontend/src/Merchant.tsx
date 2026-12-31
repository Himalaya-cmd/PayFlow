import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { QRCodeSVG } from 'qrcode.react';
import { Link, useParams } from 'react-router-dom';
import { api, explain, Problem } from './api';
import { inr, date, paise, type User } from './model';
import { Alert, Loading } from './shared';
import { CommandButton, Refund } from './Commands';

type Order = {
  id: string;
  reference: string;
  name: string;
  status: 'paid' | 'expired' | 'open';
  amountPaise: number;
  expiresAt: string;
  transactionId: string | null;
  returnedPaise: number;
};
type Dashboard = {
  shop: { name: string; balance: string };
  daily: { day: string; sales: number; grossPaise: string; netPaise: string }[];
  orders: Order[];
};
const base = '/gateway/';
function PaymentLink({ id }: { id: string }) {
  const url = location.origin + '/checkout/' + id;
  const [copied, setCopied] = useState(false);
  return (
    <div className="grid justify-items-center gap-3 p-3">
      <QRCodeSVG value={url} size={150} marginSize={4} title="Checkout QR code" />
      <a className="break-all text-sm underline" href={url}>
        {url}
      </a>
      <button
        type="button"
        className="textBtn"
        onClick={() =>
          navigator.clipboard.writeText(url).then(
            () => setCopied(true),
            () => setCopied(false)
          )
        }
      >
        {copied ? 'Copied' : 'Copy payment link'}
      </button>
    </div>
  );
}
export function Merchant() {
  const [offset, setOffset] = useState(0);
  const result = useQuery({
    queryKey: ['merchant', offset],
    queryFn: () => api<Dashboard>(base + 'merchant?offset=' + offset),
    refetchInterval: 15000,
  });
  const [link, setLink] = useState('');
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const onboarding = result.error instanceof Problem && result.error.status === 403;
  const data = result.data;
  async function save(form: HTMLFormElement) {
    const fields = new FormData(form);
    const amountPaise = paise(String(fields.get('amount')));
    if (!onboarding && (!amountPaise || amountPaise > 1000000)) {
      setError('Enter ₹0.01 to ₹10,000.');
      return;
    }
    setBusy(true);
    setError('');
    try {
      if (onboarding) await api(base + 'merchant', 'POST', { name: fields.get('name') });
      else {
        const order = await api<Order>(base + 'orders', 'POST', {
          reference: fields.get('reference'),
          amountPaise,
          expiresIn: Number(fields.get('duration')),
        });
        setLink(order.id);
        setOffset(0);
      }
      await result.refetch();
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }
  if (result.isLoading) return <Loading />;
  if (result.error && !onboarding) return <Alert text={explain(result.error)} />;
  const maximum = Math.max(1, ...(data?.daily.map(d => Number(d.grossPaise)) ?? []));
  return (
    <section>
      <h1>Merchant workspace</h1>
      <div className="grid md:grid-cols-2 gap-6 mt-6 items-start">
        <div className="grid gap-5">
          {data && (
            <section className="panel">
              <h2>{data.shop.name}</h2>
              <p className="sub">Settlement balance</p>
              <p className="amount">{inr(Number(data.shop.balance))}</p>
              {data.daily.length === 0 ? (
                <p>Paid orders will appear here.</p>
              ) : (
                <>
                  <h3 className="font-bold mt-4">Net revenue by sale date · UTC</h3>
                  {data.daily.map(d => (
                    <div key={d.day} className="my-3">
                      <div className="between">
                        <span>
                          {d.day} · {d.sales} sales
                        </span>
                        <strong>{inr(Number(d.netPaise))}</strong>
                      </div>
                      <div className="bg-slate-100 h-2 rounded-full">
                        <div
                          className="bg-teal-600 h-2 rounded-full"
                          style={{ width: (100 * Number(d.netPaise)) / maximum + '%' }}
                        />
                      </div>
                      <small>Gross {inr(Number(d.grossPaise))}</small>
                    </div>
                  ))}
                </>
              )}
            </section>
          )}
          <form
            key={String(onboarding)}
            className="panel grid gap-4"
            onSubmit={e => {
              e.preventDefault();
              void save(e.currentTarget);
            }}
          >
            <h2>{onboarding ? 'Open a merchant account' : 'New payment link'}</h2>
            {onboarding ? (
              <>
                <p>
                  Your business receives payments in a separate simulator wallet. Use a second
                  customer account to try checkout.
                </p>
                <label>
                  Business name
                  <input name="name" required maxLength={80} />
                </label>
              </>
            ) : (
              <>
                <label>
                  Order reference
                  <input required name="reference" maxLength={64} placeholder="INV-001" />
                </label>
                <label>
                  Order amount
                  <input required name="amount" inputMode="decimal" placeholder="0.00" />
                </label>
                <label>
                  Expires in{' '}
                  <select name="duration" className="border rounded-lg p-2">
                    <option value="900">15 minutes</option>
                    <option value="3600">1 hour</option>
                    <option value="86400">1 day</option>
                  </select>
                </label>
              </>
            )}
            <Alert text={error} />
            <button disabled={busy} className="primary">
              {onboarding ? 'Open merchant account' : 'Create payment link'}
            </button>
          </form>
          {link && (
            <div className="panel">
              <PaymentLink id={link} />
            </div>
          )}
        </div>
        {data && (
          <div className="panel">
            <div className="between">
              <h2>Orders</h2>
              <button className="textBtn" onClick={() => result.refetch()}>
                Refresh orders
              </button>
            </div>
            {!data.orders.length && <p className="sub mt-4">No orders on this page.</p>}
            {data.orders.map(o => (
              <article className="border-b border-slate-200 py-5 break-all" key={o.id}>
                <div className="between">
                  <strong>{o.reference}</strong>
                  <strong>{inr(o.amountPaise)}</strong>
                </div>
                <span className="chip">{o.status}</span>
                {o.status === 'open' && (
                  <button className="textBtn ml-3" onClick={() => setLink(o.id)}>
                    Show link
                  </button>
                )}
                {o.transactionId && (
                  <>
                    <p className="meta">{o.transactionId}</p>
                    <p>Returned {inr(o.returnedPaise)}</p>
                    {o.amountPaise > o.returnedPaise && (
                      <Refund id={o.transactionId} remaining={o.amountPaise - o.returnedPaise} />
                    )}
                  </>
                )}
              </article>
            ))}
            <div className="between mt-5">
              <button className="textBtn" disabled={!offset} onClick={() => setOffset(offset - 50)}>
                Previous
              </button>
              <button
                className="textBtn"
                disabled={data.orders.length < 50}
                onClick={() => setOffset(offset + 50)}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    </section>
  );
}
export function Checkout({ user }: { user: User }) {
  const { id } = useParams();
  const path = base + 'checkout/' + id;
  const order = useQuery({
    queryKey: ['checkout', id],
    queryFn: () => api<Order>(path),
    refetchInterval: 10000,
  });
  if (order.error) return <Alert text={explain(order.error)} />;
  if (!order.data) return <Loading />;
  const o = order.data;
  return (
    <section className="narrow compact panel grid gap-5 break-all">
      <p>Hosted checkout · {user.fullName}</p>
      <h1>{o.name}</h1>
      <p>Order {o.reference}</p>
      <div className="amount">{inr(o.amountPaise)}</div>
      {o.status === 'open' ? (
        <>
          <p>Expires {date(o.expiresAt)}</p>
          <CommandButton
            key={o.id}
            path={path}
            terms={{}}
            label={'Pay ' + inr(o.amountPaise) + ' from wallet'}
          />
        </>
      ) : (
        <h2>{o.status === 'paid' ? 'Order paid' : 'Payment link expired'}</h2>
      )}
      {o.transactionId && (
        <Link className="textBtn" to={'/history/' + o.transactionId}>
          Payment receipt
        </Link>
      )}
    </section>
  );
}
