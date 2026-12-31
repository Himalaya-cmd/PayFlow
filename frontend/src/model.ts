import { z } from 'zod';
export type User = { id: string; fullName: string; email: string };
export type Session = { id: string; createdAt: string; expiresAt: string; current: boolean };
export type Wallet = { id: string; balance: number; currency: string };
export type Transfer = {
  transactionId: string;
  amountPaise: number;
  direction: 'sent' | 'received';
  status: 'completed' | 'failed' | 'pending';
  fromWallet: { id: string };
  toWallet: { id: string };
  description: string | null;
  createdAt: string;
  completedAt: string | null;
};
export type Notice = {
  eventId: string;
  transactionId: string;
  amountPaise: number;
  createdAt: string;
};
export const password = z
  .string()
  .min(8, 'Use at least 8 characters.')
  .refine(v => new TextEncoder().encode(v).length <= 72, 'Use at most 72 UTF-8 bytes.');
export const intentSchema = z
  .object({
    toWalletId: z.guid(),
    amountPaise: z.number().int().positive().safe(),
    description: z.string().max(500),
    idempotencyKey: z.uuid(),
  })
  .strict();
export type Intent = z.infer<typeof intentSchema>;

export function checkoutDestination(pathname: string, state: unknown) {
  const candidate =
    state && typeof state === 'object' && 'checkout' in state ? state.checkout : pathname;
  if (typeof candidate !== 'string' || !candidate.startsWith('/checkout/')) return;
  const id = candidate.slice('/checkout/'.length);
  if (z.uuid().safeParse(id).success) return '/checkout/' + id;
}

export function paise(text: string) {
  if (!/^\d{1,14}(?:\.\d{1,2})?$/.test(text)) return null;
  const [whole, part = ''] = text.split('.');
  const exact = BigInt(whole) * 100n + BigInt(part.padEnd(2, '0'));
  return exact > 0n && exact <= BigInt(Number.MAX_SAFE_INTEGER) ? Number(exact) : null;
}
export function inr(value: number) {
  if (!Number.isSafeInteger(value) || value < 0) throw Error('Unexpected amount');
  const integer = BigInt(value);
  return (
    '₹' + (integer / 100n).toLocaleString('en-IN') + '.' + String(integer % 100n).padStart(2, '0')
  );
}
export function short(id: string) {
  return id.slice(0, 8) + '…' + id.slice(-5);
}
export function date(iso: string) {
  return new Date(iso).toLocaleString('en-IN', {
    day: 'numeric',
    month: 'short',
    year: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  });
}
