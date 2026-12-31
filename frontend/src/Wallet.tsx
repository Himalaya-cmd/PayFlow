import { OperatorLink } from './Operator';
import { Timeline } from './Funding';
import { CirclePlus, Store } from 'lucide-react';
import { useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useQuery } from '@tanstack/react-query';
import {
  ArrowDownLeft,
  ArrowUpRight,
  ArrowLeft,
  Eye,
  EyeOff,
  ChevronRight,
  RefreshCw,
  ArrowLeftRight,
  Bell,
  WalletCards,
} from 'lucide-react';
import { api } from './api';
import { type User, type Transfer, type Wallet, type Notice, inr, short, date } from './model';
import { CopyId, Loading, Trouble } from './shared';
import { Payment } from './Send';
import { Landscape } from './Landscape';

import { useWallet } from './useWallet';

function WalletCard({ wallet }: { wallet: Wallet }) {
  const [visible, show] = useState(true);
  return (
    <section className="walletCard">
      <Landscape />
      <div className="relative">
        <div className="flex gap-2 items-center text-sm font-semibold">
          <WalletCards size={18} />
          Available balance
          <button
            aria-label={visible ? 'Hide balance' : 'Show balance'}
            onClick={() => show(!visible)}
          >
            {visible ? <Eye size={19} /> : <EyeOff size={19} />}
          </button>
        </div>
        <div className="balance">{visible ? inr(wallet.balance) : '••••••'}</div>
        <div className="text-sm mt-8 opacity-85">My wallet ID</div>
        <CopyId value={wallet.id} label="wallet ID" />
      </div>
    </section>
  );
}
export function Dashboard({ user }: { user: User }) {
  const wallet = useWallet();
  return (
    <>
      <div className="titleRow">
        <h1>Hello, {user.fullName.split(/\s/)[0]}</h1>
        <button
          className="textBtn"
          onClick={() => void wallet.refetch()}
          disabled={wallet.isFetching}
        >
          <RefreshCw size={16} className={wallet.isFetching ? 'animate-spin' : ''} />
          Refresh balance
        </button>
      </div>
      <div className="overview">
        <div className="min-w-0">
          {wallet.error ? (
            <Trouble query={wallet} />
          ) : wallet.data ? (
            <WalletCard wallet={wallet.data} />
          ) : (
            <Loading />
          )}
          <div className="workspaceLinks">
            <Link to="/funding">
              <CirclePlus size={17} /> Add money
            </Link>
            <Link to="/merchant">
              <Store size={17} /> Merchant workspace
            </Link>
            <OperatorLink />
          </div>
        </div>
        <div className="panel quick">
          {wallet.data ? (
            <Payment wallet={wallet.data} />
          ) : wallet.error ? (
            <Trouble query={wallet} />
          ) : (
            <Loading />
          )}
        </div>
        <div className="panel min-w-0">
          <div className="between">
            <h2>Recent activity</h2>
            <Link className="textBtn" to="/history">
              View all
              <ChevronRight size={16} />
            </Link>
          </div>
          <Activity recent />
        </div>
      </div>
    </>
  );
}

function Pager({
  offset,
  more,
  page,
}: {
  offset: number;
  more: boolean;
  page: (n: number) => void;
}) {
  return offset || more ? (
    <div className="between pt-5">
      <button disabled={!offset} className="textBtn" onClick={() => page(offset - 10)}>
        Previous
      </button>
      <span className="sub">Page {offset / 10 + 1}</span>
      <button
        disabled={!more || offset >= 100000}
        className="textBtn"
        onClick={() => page(offset + 10)}
      >
        Next
      </button>
    </div>
  ) : null;
}
function Activity({ recent = false }: { recent?: boolean }) {
  const [offset, page] = useState(0);
  const limit = recent ? 4 : 10;
  const q = useQuery({
    queryKey: ['transfers', offset, limit],
    queryFn: () =>
      api<{ transfers: Transfer[] }>('/transfers?limit=' + limit + '&offset=' + offset),
    refetchInterval: 20000,
  });
  if (q.error) return <Trouble query={q} />;
  if (!q.data) return <Loading />;
  return (
    <>
      {!q.data.transfers.length && (
        <div className="empty">
          <ArrowLeftRight /> <strong>{offset ? 'End of activity' : 'No transfers yet'}</strong>
          {!offset && 'Your sent and received payments will appear here.'}
        </div>
      )}
      {q.data.transfers.map(tx => {
        const sent = tx.direction === 'sent';
        return (
          <Link className="entry" key={tx.transactionId} to={'/history/' + tx.transactionId}>
            <span className={sent ? 'badge' : 'badge incoming'}>
              {sent ? <ArrowUpRight /> : <ArrowDownLeft />}
            </span>
            <div className="grow min-w-0">
              <strong className="truncate block">
                {tx.description ||
                  (sent ? 'Sent to ' : 'From ') + short(sent ? tx.toWallet.id : tx.fromWallet.id)}
              </strong>
              <span className="meta">{date(tx.createdAt)}</span>
            </div>
            <div className={'text-right shrink-0 ' + (sent ? '' : 'credit')}>
              <strong>
                {sent ? '−' : '+'}
                {inr(tx.amountPaise)}
              </strong>
              <span className="meta capitalize">{tx.status}</span>
            </div>
            <ChevronRight size={16} />
          </Link>
        );
      })}
      {!recent && <Pager offset={offset} more={q.data.transfers.length === limit} page={page} />}
    </>
  );
}

export function HistoryPage() {
  return (
    <section className="narrow">
      <h1>Activity</h1>
      <div className="panel mt-6">
        <h2>All transactions</h2>
        <Activity />
      </div>
    </section>
  );
}

export function Detail() {
  const { id } = useParams();
  const q = useQuery({
    queryKey: ['transfer', id],
    queryFn: () => api<Transfer>('/transfers/' + encodeURIComponent(id!)),
  });
  const tx = q.data;
  return (
    <section className="narrow compact">
      <Link to="/history" className="textBtn">
        <ArrowLeft size={16} /> Activity
      </Link>
      <h1 className="mt-5">Transaction details</h1>
      <div className="panel mt-6">
        {q.error ? (
          <Trouble query={q} />
        ) : !tx ? (
          <Loading />
        ) : (
          <>
            <div className="text-center mb-7">
              <p>{tx.direction === 'sent' ? 'Sent' : 'Received'}</p>
              <div className="amount">{inr(tx.amountPaise)}</div>
              <strong className="chip capitalize">{tx.status}</strong>
            </div>
            <dl>
              <dt>Transaction ID</dt>
              <dd>
                <CopyId value={tx.transactionId} label="transaction ID" />
              </dd>
              <dt>From wallet</dt>
              <dd>
                <CopyId value={tx.fromWallet.id} label="sender wallet ID" />
              </dd>
              <dt>To wallet</dt>
              <dd>
                <CopyId value={tx.toWallet.id} label="recipient wallet ID" />
              </dd>
              <dt>Date</dt>
              <dd>{date(tx.completedAt ?? tx.createdAt)}</dd>
              {tx.description && (
                <>
                  <dt>Note</dt>
                  <dd>{tx.description}</dd>
                </>
              )}
            </dl>
            <Timeline tx={tx} />
          </>
        )}
      </div>
    </section>
  );
}

export function Notifications() {
  const [offset, page] = useState(0);
  const q = useQuery({
    queryKey: ['notifications', offset],
    queryFn: () => api<{ notifications: Notice[] }>('/notifications?limit=10&offset=' + offset),
    refetchInterval: 10000,
  });
  return (
    <section className="narrow">
      <div className="titleRow">
        <h1>Notifications</h1>
        <button
          aria-label="Refresh notifications"
          className="textBtn"
          onClick={() => void q.refetch()}
        >
          <RefreshCw size={18} />
        </button>
      </div>
      <div className="panel">
        {q.error ? (
          <Trouble query={q} />
        ) : !q.data ? (
          <Loading />
        ) : (
          <>
            {!q.data.notifications.length && (
              <div className="empty">
                <Bell />
                <strong>{offset ? 'End of notifications' : 'All caught up'}</strong>Incoming payment
                notifications will appear here.
              </div>
            )}
            {q.data.notifications.map(n => (
              <Link className="entry" to={'/history/' + n.transactionId} key={n.eventId}>
                <span className="badge incoming">
                  <ArrowDownLeft />
                </span>
                <div className="grow">
                  <strong>Received {inr(n.amountPaise)}</strong>
                  <span className="meta">{date(n.createdAt)}</span>
                </div>
                <ChevronRight size={18} />
              </Link>
            ))}
            <Pager offset={offset} more={q.data.notifications.length === 10} page={page} />
          </>
        )}
      </div>
    </section>
  );
}
