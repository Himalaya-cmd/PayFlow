import { randomUUID } from 'node:crypto';
import { expect } from 'vitest';
import request from 'supertest';
import { createApp } from '../src/app.js';
import { query, withTransaction } from '../src/shared/database/index.js';
import { openSession } from '../src/modules/auth/repositories/session.repository.js';

export const app = createApp();
export const path = '/api/v1/transfers';

// Funding only happens on INSERT in a disposable test database.
export async function funded(balance: number, currency = 'INR') {
  const email = randomUUID() + '@example.org';
  const result = await query<{ id: string; user_id: string }>(
    `WITH fixture AS (
       INSERT INTO users(email, full_name, password_hash) VALUES ($1, 'Fixture', 'unused') RETURNING id
     )
     INSERT INTO wallets(user_id, balance, currency, id)
     SELECT id, $2, $3, $4 FROM fixture RETURNING id, user_id`,
    [email, balance, currency, 'a' + randomUUID().slice(1)]
  );
  const row = result.rows[0]!;
  return {
    id: row.id,
    token: (await withTransaction(client => openSession(client, row.user_id, 0))).accessToken,
  };
}

export type Actor = Awaited<ReturnType<typeof funded>>;

export function send(
  from: Actor,
  to: Actor,
  amountPaise: number,
  key = 'payment',
  description?: string
) {
  return request(app)
    .post(path)
    .auth(from.token, { type: 'bearer' })
    .send({ toWalletId: to.id, amountPaise, idempotencyKey: key, description })
    .timeout({ deadline: 15000 });
}

export function history(actor: Actor, suffix = '') {
  return request(app)
    .get(path + suffix)
    .auth(actor.token, { type: 'bearer' })
    .timeout(15000);
}

export async function checkState(a: Actor, b: Actor, first: number, second: number, count: number) {
  const ids = [a.id, b.id];
  const wallets = await query<{ id: string; balance: string }>(
    'SELECT id, balance FROM wallets WHERE id = ANY($1::uuid[])',
    [ids]
  );
  expect(Object.fromEntries(wallets.rows.map(row => [row.id, row.balance]))).toEqual({
    [a.id]: String(first),
    [b.id]: String(second),
  });
  const transfers = await query(
    `SELECT t.id, t.status, t.amount, t.source_wallet_id, t.destination_wallet_id,
            d.amount AS debit, c.amount AS credit, d.wallet_id AS sender, c.wallet_id AS recipient
     FROM transactions t
     LEFT JOIN ledger_entries d ON d.transaction_id=t.id AND d.entry_type='debit'
     LEFT JOIN ledger_entries c ON c.transaction_id=t.id AND c.entry_type='credit'
     WHERE t.source_wallet_id = ANY($1::uuid[]) OR t.destination_wallet_id = ANY($1::uuid[])`,
    [ids]
  );
  expect(transfers.rows).toHaveLength(count);
  for (const tx of transfers.rows) {
    expect(tx).toMatchObject({
      status: 'completed',
      debit: tx.amount,
      credit: tx.amount,
      sender: tx.source_wallet_id,
      recipient: tx.destination_wallet_id,
    });
  }
  const entries = await query('SELECT id FROM ledger_entries WHERE wallet_id = ANY($1::uuid[])', [
    ids,
  ]);
  expect(entries.rowCount).toBe(count * 2);
}
