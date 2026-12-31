import { query, withTransaction } from '../../shared/database/index.js';
import {
  AppError,
  AuthorizationError,
  BusinessRuleError,
  ConflictError,
  IdempotencyError,
  NotFoundError,
} from '../../shared/errors/index.js';
import { postOperation } from '../transfers/services/transfer.service.js';
import { security } from '../../shared/config/security.js';

export async function onboard(user: string, name: string) {
  return withTransaction(async c => {
    await c.query('SELECT id FROM users WHERE id=$1 FOR NO KEY UPDATE', [user]);
    const existing = (
      await c.query<{ id: string; name: string }>(
        'SELECT id,name FROM merchants WHERE owner_id=$1',
        [user]
      )
    ).rows[0];
    if (existing) {
      if (existing.name !== name) throw new ConflictError('Merchant already registered');
      return existing;
    }
    return (
      await c.query<{ id: string; name: string }>(
        `WITH account AS (INSERT INTO users(email,password_hash,full_name) VALUES(gen_random_uuid() || '@merchant.invalid','!',$2::text) RETURNING id),
 wallet AS (INSERT INTO wallets(user_id,currency) SELECT id,'INR' FROM account RETURNING id)
 INSERT INTO merchants(owner_id,wallet_id,name) SELECT $1,id,$2 FROM wallet RETURNING id,name`,
        [user, name]
      )
    ).rows[0];
  });
}

export async function merchant(user: string) {
  const row = (
    await query<{ id: string; name: string; balance: string }>(
      `SELECT m.id,m.name,w.balance FROM merchants m JOIN wallets w ON w.id=m.wallet_id WHERE owner_id=$1`,
      [user]
    )
  ).rows[0];
  if (!row) throw new AuthorizationError('Merchant account required');
  return row;
}

const fields = `o.id,m.name,o.reference,o.amount::int AS "amountPaise",o.created_at AS "createdAt",o.expires_at AS "expiresAt",
 CASE WHEN a.transaction_id IS NOT NULL THEN 'paid' WHEN o.expires_at<=clock_timestamp() THEN 'expired' ELSE 'open' END status`;
const tables = `FROM merchant_orders o JOIN merchants m ON m.id=o.merchant_id
 LEFT JOIN checkout_attempts a ON a.order_id=o.id AND a.transaction_id IS NOT NULL`;
export async function checkout(id: string, user: string) {
  const row = (
    await query(
      `SELECT ${fields},CASE WHEN a.payer=$2 OR m.owner_id=$2 THEN a.transaction_id END AS "transactionId" ${tables} WHERE o.id=$1`,
      [id, user]
    )
  ).rows[0];
  if (!row) throw new NotFoundError('Checkout');
  return { ...row, url: security.origin + '/checkout/' + id };
}
export async function createOrder(
  user: string,
  input: { reference: string; amountPaise: number; expiresIn: number }
) {
  const m = await merchant(user);
  const params = [m.id, input.reference, input.amountPaise, input.expiresIn];
  await query(
    `INSERT INTO merchant_orders(merchant_id,reference,amount,duration,expires_at)
 VALUES($1,$2,$3,$4,clock_timestamp()+make_interval(secs=>$4::int)) ON CONFLICT DO NOTHING`,
    params
  );
  const order = (
    await query<{ id: string; matches: boolean }>(
      'SELECT id,amount=$3 AND duration=$4 AS matches FROM merchant_orders WHERE merchant_id=$1 AND reference=$2',
      params
    )
  ).rows[0];
  if (!order?.matches) throw new IdempotencyError();
  return checkout(order.id, user);
}

export async function confirm(user: string, id: string, key: string) {
  try {
    return await withTransaction(async c => {
      const order = (
        await c.query<{ wallet_id: string; owner_id: string; amount: string }>(
          `SELECT m.wallet_id,m.owner_id,o.amount FROM merchant_orders o JOIN merchants m ON m.id=o.merchant_id WHERE o.id=$1 FOR NO KEY UPDATE OF o`,
          [id]
        )
      ).rows[0];
      if (!order) throw new NotFoundError('Checkout');
      if (order.owner_id === user) throw new AuthorizationError('Use a separate customer account');
      const old = (
        await c.query<{ order_id: string; transaction_id: string | null }>(
          'SELECT order_id,transaction_id FROM checkout_attempts WHERE payer=$1 AND request_key=$2',
          [user, key]
        )
      ).rows[0];
      if (old) {
        if (old.order_id !== id) throw new IdempotencyError();
        return old.transaction_id;
      }
      if (
        (
          await c.query(
            'SELECT FROM checkout_attempts WHERE order_id=$1 AND transaction_id IS NOT NULL',
            [id]
          )
        ).rowCount
      )
        throw new ConflictError('Order already paid');
      if (
        (
          await c.query(
            'SELECT FROM merchant_orders WHERE id=$1 AND expires_at<=clock_timestamp()',
            [id]
          )
        ).rowCount
      )
        throw new BusinessRuleError('Order expired');
      const result = await postOperation(
        c,
        user,
        order.wallet_id,
        Number(order.amount),
        'Merchant checkout'
      );
      const tx = result instanceof AppError ? null : result.transactionId;
      await c.query(
        'INSERT INTO checkout_attempts(order_id,payer,request_key,transaction_id) VALUES($1,$2,$3,$4)',
        [id, user, key, tx]
      );
      return tx;
    });
  } catch (error) {
    if (error instanceof Error && 'code' in error) {
      if (error.code === '23505') throw new IdempotencyError();
      if (error.code === '23514' && error.message === 'Expired or mismatched checkout')
        throw new BusinessRuleError('Order expired');
    }
    throw error;
  }
}

export async function dashboard(user: string, offset: number) {
  const shop = await merchant(user);
  const orders = await query(
    `SELECT ${fields},a.transaction_id AS "transactionId",a.created_at AS "paidAt",
 coalesce((SELECT sum(amount) FROM payment_returns WHERE original_id=a.transaction_id AND transaction_id IS NOT NULL),0)::int AS "returnedPaise"
 ${tables} WHERE m.id=$1 ORDER BY o.created_at DESC,o.id LIMIT 50 OFFSET $2`,
    [shop.id, offset]
  );
  const daily = await query(
    `SELECT (a.created_at AT TIME ZONE 'UTC')::date::text AS day,count(*)::int AS sales,sum(o.amount)::text AS "grossPaise",
 sum(o.amount-coalesce((SELECT sum(amount) FROM payment_returns WHERE original_id=a.transaction_id AND transaction_id IS NOT NULL),0))::text AS "netPaise"
 ${tables} WHERE m.id=$1 AND a.transaction_id IS NOT NULL GROUP BY 1 ORDER BY 1 DESC LIMIT 30`,
    [shop.id]
  );
  return { shop, orders: orders.rows, daily: daily.rows };
}
