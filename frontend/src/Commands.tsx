import { useState } from 'react';
import { api, cache, Problem, explain, snapshot } from './api';
import { Alert } from './shared';
import { paise, inr } from './model';

type Terms = { amountPaise?: number; kind?: string; scenario?: string };
type Receipt = { transactionId: string | null; status: string };
type Command = Terms & { idempotencyKey: string };

// Hold the lock through confirmation so an old tab cannot submit a second key.
export function CommandButton({
  path,
  terms,
  label,
  onSuccess,
}: {
  path: string;
  terms: Terms | null;
  label: string;
  onSuccess?: (result: Receipt) => void;
}) {
  const auth = snapshot();
  const storage = 'payflow.command.' + (auth.status === 'ready' ? auth.user.id : 'guest') + path;
  const read = () => JSON.parse(localStorage.getItem(storage) ?? 'null') as Command | null;
  const [pending, setPending] = useState(read);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState('');
  const [receipt, setReceipt] = useState<Receipt>();
  async function submit() {
    setBusy(true);
    setMessage('');
    try {
      if (!navigator.locks) throw new Error();
      await navigator.locks.request(storage, { ifAvailable: true }, async lock => {
        if (!lock) {
          setMessage('Already submitting in another tab. Check activity.');
          return;
        }
        const existing = read();
        if (existing?.idempotencyKey !== pending?.idempotencyKey) {
          setPending(existing);
          setMessage('Request changed in another tab. Check activity before continuing.');
          return;
        }
        if (!terms && !existing) {
          setMessage('Enter a valid amount.');
          return;
        }
        const body = existing ?? { ...terms, idempotencyKey: crypto.randomUUID() };
        localStorage.setItem(storage, JSON.stringify(body));
        setPending(body);
        let result: Receipt;
        try {
          result = await api<Receipt>(path, 'POST', body);
        } catch (error) {
          if (error instanceof Problem && [400, 403, 404, 409, 422].includes(error.status)) {
            localStorage.removeItem(storage);
            setPending(null);
          }
          throw error;
        }
        localStorage.removeItem(storage);
        setPending(null);
        setReceipt(result);
        onSuccess?.(result);
        await cache.invalidateQueries();
      });
    } catch (error) {
      setMessage(explain(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="grid gap-2">
      {pending && (
        <p role="status">
          Waiting for confirmation {pending.amountPaise ? inr(pending.amountPaise) : ''}{' '}
          {pending.kind ?? pending.scenario}. Retry uses the original details.
        </p>
      )}
      <Alert text={message} />
      {receipt ? (
        <div role="status">
          <strong className="capitalize">{receipt.status}</strong>{' '}
          {receipt.transactionId && <span className="break-all">{receipt.transactionId}</span>}{' '}
          <button className="textBtn" onClick={() => setReceipt(undefined)}>
            Done
          </button>
        </div>
      ) : (
        <button className="primary" disabled={busy || (!terms && !pending)} onClick={submit}>
          {busy ? 'Confirming…' : pending ? 'Retry original request' : label}
        </button>
      )}
    </div>
  );
}
export function Refund({ id, remaining }: { id: string; remaining: number }) {
  const [value, setValue] = useState('');
  const [reverse, setReverse] = useState(false);
  const amount = paise(value);
  return (
    <details className="my-3">
      <summary className="cursor-pointer font-bold">Return funds</summary>
      <div className="grid gap-3 py-3">
        <p>Refundable {inr(remaining)}</p>
        <select
          aria-label="Return type"
          className="border rounded-lg p-3"
          value={reverse ? 'reversal' : 'refund'}
          onChange={e => setReverse(e.target.value === 'reversal')}
        >
          <option value="refund">Refund</option>
          <option value="reversal">Reverse full original payment</option>
        </select>
        {!reverse && (
          <label>
            Refund amount
            <input
              inputMode="decimal"
              value={value}
              onChange={e => setValue(e.target.value)}
              placeholder="0.00"
            />
          </label>
        )}
        <CommandButton
          path={'/operations/payments/' + id + '/returns'}
          terms={
            reverse
              ? { kind: 'reversal' }
              : amount && amount <= remaining
                ? { kind: 'refund', amountPaise: amount }
                : null
          }
          label={reverse ? 'Confirm reversal' : 'Confirm refund'}
          onSuccess={() => setValue('')}
        />
      </div>
    </details>
  );
}
