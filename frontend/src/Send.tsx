import { useEffect, useRef, useState } from 'react';
import { useForm } from 'react-hook-form';
import { zodResolver } from '@hookform/resolvers/zod';
import { z } from 'zod';
import { Link } from 'react-router-dom';
import { ArrowRight, ArrowUpRight, CircleCheck, CircleX, Clock3, ShieldCheck } from 'lucide-react';
import { cache, api, Problem, snapshot, explain } from './api';
import { inr, paise, intentSchema, type Intent, type Wallet } from './model';
import { Alert, Loading, Trouble } from './shared';
import { useWallet } from './useWallet';

const fields = z.object({
  toWalletId: z.string().trim().toLowerCase().pipe(z.guid('Enter a valid wallet ID.')),
  amount: z
    .string()
    .trim()
    .refine(v => paise(v) !== null, 'Enter a positive INR amount with up to two decimal places.'),
  description: z
    .string()
    .trim()
    .max(500, 'Use up to 500 characters.')
    .regex(/^[^\0\uD800-\uDFFF]*$/u, 'Invalid character.'),
});
type Draft = z.infer<typeof fields>;
type Stage =
  | { step: 'edit' }
  | { step: 'review'; intent: Intent; version: string | null }
  | { step: 'pending'; intent: Intent; notice?: string }
  | { step: 'success'; intent: Intent; id: string }
  | { step: 'failure'; notice: string }
  | { step: 'blocked' };
const blocked: Stage = { step: 'blocked' };
const storageKey = (id: string) => 'payflow.payment.' + id;
function restore(raw: string | null): Stage {
  try {
    if (!raw || raw.startsWith('done:')) return { step: 'edit' };
    return { step: 'pending', intent: intentSchema.parse(JSON.parse(raw)) };
  } catch {
    return blocked;
  }
}
function resume(walletId: string): Stage {
  try {
    return restore(localStorage.getItem(storageKey(walletId)));
  } catch {
    return blocked;
  }
}

// Re-parse both copies because JSON field order may change during a reload.
function samePayment(raw: string | null, intent: Intent) {
  if (!raw || raw.startsWith('done:')) return false;
  const stored = intentSchema.parse(JSON.parse(raw));
  return (
    stored.idempotencyKey === intent.idempotencyKey &&
    stored.toWalletId === intent.toWalletId &&
    stored.description === intent.description &&
    stored.amountPaise === intent.amountPaise
  );
}

export function Payment({ wallet }: { wallet: Wallet }) {
  const [stage, setStage] = useState<Stage>(() => resume(wallet.id));
  const heading = useRef<HTMLHeadingElement>(null);
  const lastStep = useRef(stage.step);
  useEffect(() => {
    if (lastStep.current === stage.step) return;
    lastStep.current = stage.step;
    heading.current?.focus();
  }, [stage.step]);
  const [busy, setBusy] = useState(false);
  const submitting = useRef(false);
  const {
    register,
    handleSubmit,
    setError,
    reset,
    formState: { errors },
  } = useForm<Draft>({ resolver: zodResolver(fields) });
  const key = storageKey(wallet.id);
  const review = handleSubmit(data => {
    if (data.toWalletId === wallet.id)
      return setError('toWalletId', { message: 'Choose a different wallet.' });
    let version: string | null;
    try {
      version = localStorage.getItem(key);
    } catch {
      return setStage(blocked);
    }
    const existing = restore(version);
    if (existing.step !== 'edit') return setStage(existing);
    setStage({
      step: 'review',
      version,
      intent: {
        idempotencyKey: crypto.randomUUID(),
        amountPaise: paise(data.amount)!,
        toWalletId: data.toWalletId,
        description: data.description,
      },
    });
  });
  function restart() {
    reset();
    setStage(resume(wallet.id));
  }

  async function confirm() {
    if (submitting.current || (stage.step !== 'review' && stage.step !== 'pending')) return;
    submitting.current = true;
    setBusy(true);
    const { intent } = stage;
    const owner = snapshot();
    try {
      await navigator.locks.request(key, async () => {
        if (owner !== snapshot()) return;
        const previous = localStorage.getItem(key);
        // Do not replay an obsolete confirmation from another tab.
        if (stage.step === 'review' ? previous !== stage.version : !samePayment(previous, intent)) {
          const current = resume(wallet.id);
          setStage(
            current.step === 'edit'
              ? {
                  step: 'failure',
                  notice: 'Activity changed in another tab. Check your history before sending.',
                }
              : current
          );
          return;
        }
        localStorage.setItem(key, JSON.stringify(intent));
        try {
          const receipt = await api<{ transactionId: string; status: string }>(
            '/transfers',
            'POST',
            intent
          );
          if (receipt.status !== 'completed' || !receipt.transactionId)
            throw Error('Missing receipt');
          localStorage.setItem(key, 'done:' + crypto.randomUUID());
          setStage({ step: 'success', id: receipt.transactionId, intent });
        } catch (error) {
          if (error instanceof Problem && [400, 404, 409, 413, 415, 422].includes(error.status)) {
            localStorage.setItem(key, 'done:' + crypto.randomUUID());
            setStage({ step: 'failure', notice: explain(error) });
          } else {
            setStage({
              step: 'pending',
              intent,
              notice:
                error instanceof Problem
                  ? explain(error)
                  : 'No confirmation received. The transfer may have completed.',
            });
          }
        } finally {
          void cache.invalidateQueries({ queryKey: ['wallet'] });
          void cache.invalidateQueries({ queryKey: ['transfers'] });
        }
      });
    } catch {
      setStage(blocked);
    } finally {
      submitting.current = false;
      setBusy(false);
    }
  }

  if (stage.step === 'blocked')
    return (
      <Alert text="Cannot safely recover this payment. Check browser storage and activity before sending." />
    );
  if (stage.step === 'success')
    return (
      <div className="outcome" role="status">
        <CircleCheck />
        <h2>Payment successful</h2>
        <div className="amount">{inr(stage.intent.amountPaise)}</div>
        <Link className="primary" to={'/history/' + stage.id}>
          View transaction <ArrowRight size={18} />
        </Link>
        <button className="textBtn" onClick={restart}>
          Send another payment
        </button>
      </div>
    );
  if (stage.step === 'failure')
    return (
      <div className="outcome failed" role="alert">
        <CircleX />
        <h2>Payment not sent</h2>
        <p>{stage.notice}</p>
        <Link className="textBtn" to="/history">
          Check activity
        </Link>
        <button className="secondary" onClick={restart}>
          Start a new payment
        </button>
      </div>
    );
  if (stage.step === 'review' || stage.step === 'pending') {
    const pending = stage.step === 'pending';
    return (
      <div className="space-y-5">
        <h2 tabIndex={-1} ref={heading} aria-live="polite">
          {busy ? 'Sending payment…' : pending ? 'Payment pending' : 'Confirm payment'}
        </h2>
        {pending && (
          <div className="note" role="status">
            <Clock3 size={20} />
            {stage.notice ?? 'The last payment is unconfirmed.'} Retry only these original details
            to avoid paying twice.
          </div>
        )}
        <dl>
          <dt>Amount</dt>
          <dd className="amount">{inr(stage.intent.amountPaise)}</dd>
          <dt>Recipient wallet</dt>
          <dd>{stage.intent.toWalletId}</dd>
          {stage.intent.description && (
            <>
              <dt>Note</dt>
              <dd>{stage.intent.description}</dd>
            </>
          )}
        </dl>
        <button disabled={busy} className="primary" onClick={confirm}>
          {busy ? 'Sending…' : pending ? 'Retry same payment' : 'Confirm and send'}{' '}
          <ArrowUpRight size={18} />
        </button>
        {pending ? (
          <Link className="textBtn" to="/history">
            Check activity
          </Link>
        ) : (
          <button className="secondary" disabled={busy} onClick={() => setStage({ step: 'edit' })}>
            Edit details
          </button>
        )}
      </div>
    );
  }
  return (
    <form className="space-y-5" onSubmit={review} noValidate>
      <h2 tabIndex={-1} ref={heading} className="flex gap-2 items-center">
        <ArrowUpRight />
        Send money
      </h2>
      <div>
        <label htmlFor="recipient">Recipient wallet ID</label>
        <input
          id="recipient"
          {...register('toWalletId')}
          placeholder="Paste wallet ID"
          autoComplete="off"
          aria-invalid={!!errors.toWalletId}
        />
        <Alert text={errors.toWalletId?.message} />
      </div>
      <div>
        <label htmlFor="amount">Amount</label>
        <div className="control money">
          <span>₹</span>
          <input
            {...register('amount')}
            id="amount"
            inputMode="decimal"
            placeholder="0.00"
            aria-invalid={!!errors.amount}
          />
          <span>INR</span>
        </div>
        <Alert text={errors.amount?.message} />
      </div>
      <div>
        <label htmlFor="description">
          Note <span className="sub font-normal">(optional)</span>
        </label>
        <input
          id="description"
          {...register('description')}
          maxLength={500}
          placeholder="What’s it for?"
          autoComplete="off"
        />
        <Alert text={errors.description?.message} />
      </div>
      <button className="primary">
        Review payment <ArrowRight size={18} />
      </button>
      <p className="sub text-center text-sm flex items-center justify-center gap-2">
        <ShieldCheck size={16} /> Simulated transfer
      </p>
    </form>
  );
}
export function Send() {
  const wallet = useWallet();
  return (
    <div className="narrow compact">
      <div className="panel">
        {wallet.data ? (
          <Payment wallet={wallet.data} />
        ) : wallet.error ? (
          <Trouble query={wallet} />
        ) : (
          <Loading />
        )}
      </div>
    </div>
  );
}
