import { useState } from 'react';
import { Check, Copy, Eye, EyeOff, LockKeyhole, RefreshCw } from 'lucide-react';
import type { UseFormRegisterReturn } from 'react-hook-form';
import { explain } from './api';

export function Logo() {
  return (
    <div className="logo">
      <img src="/mark.svg" width="40" height="40" alt="" />
      PayFlow
    </div>
  );
}
export function Alert({ text }: { text?: string }) {
  return text ? (
    <p role="alert" className="warning">
      {text}
    </p>
  ) : null;
}
export function Loading() {
  return (
    <p className="sub flex items-center gap-2 py-6" role="status">
      <RefreshCw className="animate-spin" size={16} /> Loading…
    </p>
  );
}
export function Trouble({ query }: { query: { error: unknown; refetch: () => unknown } }) {
  return (
    <div className="py-4">
      <Alert text={explain(query.error)} />
      <button className="textBtn mt-3" onClick={() => query.refetch()}>
        Try again
      </button>
    </div>
  );
}
export function Password({
  label = 'Password',
  field,
  error,
  create = false,
}: {
  label?: string;
  field: UseFormRegisterReturn;
  error?: string;
  create?: boolean;
}) {
  const [show, toggle] = useState(false);
  return (
    <div>
      <label htmlFor={field.name}>{label}</label>
      <div className="control">
        <LockKeyhole />
        <input
          id={field.name}
          aria-invalid={!!error}
          aria-describedby={error ? field.name + '-error' : undefined}
          {...field}
          type={show ? 'text' : 'password'}
          autoComplete={create ? 'new-password' : 'current-password'}
          placeholder={create ? 'At least 8 characters' : 'Enter your password'}
        />
        <button
          aria-label={(show ? 'Hide ' : 'Show ') + label.toLowerCase()}
          type="button"
          onClick={() => toggle(!show)}
        >
          {show ? <EyeOff /> : <Eye />}
        </button>
      </div>
      {error && (
        <p className="invalid" role="alert" id={field.name + '-error'}>
          {error}
        </p>
      )}
    </div>
  );
}
export function CopyId({ value, label }: { value: string; label: string }) {
  const [status, set] = useState('');
  async function copy() {
    try {
      await navigator.clipboard.writeText(value);
      set('Copied');
    } catch {
      set('Select the ID to copy');
    }
    setTimeout(() => set(''), 2500);
  }
  return (
    <button type="button" className="copy" aria-label={'Copy ' + label} onClick={copy}>
      <span className="select-all">{value}</span>
      {status === 'Copied' ? <Check /> : <Copy />}
      <small aria-live="polite">{status}</small>
    </button>
  );
}
