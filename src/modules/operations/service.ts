import { query, withTransaction } from '../../shared/database/index.js';
import {
  AppError,
  ConflictError,
  NotFoundError,
  IdempotencyError,
} from '../../shared/errors/index.js';
import { postOperation } from '../transfers/services/transfer.service.js';
import { simulator, verify, type Event, type Scenario, type PaymentProvider } from './provider.js';

export async function funding(user: string, id?: string) {
  const result = await query(
    `SELECT i.id,i.amount::int AS "amountPaise",i.scenario,i.created_at AS "createdAt",
 e.received_at AS "resolvedAt",e.transaction_id AS "transactionId",
 CASE WHEN e.event_id IS NULL THEN 'pending' WHEN e.transaction_id IS NULL THEN 'failed' ELSE 'completed' END status
 FROM funding_intents i JOIN wallets w ON i.wallet_id=w.id LEFT JOIN funding_events e ON e.intent_id=i.id
 WHERE w.user_id=$1 AND ($2::uuid IS NULL OR i.id=$2) ORDER BY i.created_at DESC LIMIT 50`,
    [user, id]
  );
  if (id && !result.rowCount) throw new NotFoundError('Top-up');
  return result.rows;
}

export async function topUp(
  user: string,
  input: { idempotencyKey: string; amountPaise: number; scenario: Scenario },
  provider: PaymentProvider = simulator
) {
  const terms = [user, input.idempotencyKey, input.amountPaise, input.scenario];
  await query(
    `INSERT INTO funding_intents(wallet_id,request_key,amount,scenario)
 SELECT id,$2,$3,$4 FROM wallets WHERE user_id=$1 AND currency='INR' ON CONFLICT DO NOTHING`,
    terms
  );
  const intent = (
    await query<{ id: string; matches: boolean }>(
      `SELECT i.id,i.amount=$3 AND i.scenario=$4 AS matches FROM funding_intents i
 JOIN wallets w ON w.id=i.wallet_id WHERE w.user_id=$1 AND i.request_key=$2`,
      terms
    )
  ).rows[0];
  if (!intent) throw new NotFoundError('INR wallet');
  if (!intent.matches) throw new IdempotencyError();
  for (const delivery of provider.submit(intent.id, input.amountPaise, input.scenario))
    await receive(verify(delivery));
  return (await funding(user, intent.id))[0];
}

export async function receive(event: Event) {
  return withTransaction(async client => {
    const intent = (
      await client.query<{ wallet_id: string; user_id: string; amount: string }>(
        `SELECT i.wallet_id,w.user_id,i.amount
 FROM funding_intents i CROSS JOIN treasury r JOIN wallets w ON w.id=r.wallet_id WHERE i.id=$1 FOR NO KEY UPDATE OF i`,
        [event.intentId]
      )
    ).rows[0];
    if (!intent) throw new NotFoundError('Intent');
    if (Number(intent.amount) !== event.amountPaise) throw new ConflictError('Incorrect amount');
    const prior = await client.query<{ intent_id: string; outcome: string }>(
      'SELECT intent_id,outcome FROM funding_events WHERE event_id=$1 OR intent_id=$2',
      [event.eventId, event.intentId]
    );
    if (prior.rowCount) {
      if (
        prior.rowCount !== 1 ||
        prior.rows[0]?.intent_id !== event.intentId ||
        prior.rows[0].outcome !== event.outcome
      )
        throw new ConflictError('Conflicting provider event');
      return { duplicate: true };
    }
    const result =
      event.outcome === 'success'
        ? await postOperation(
            client,
            intent.user_id,
            intent.wallet_id,
            event.amountPaise,
            'Simulated top-up',
            true
          )
        : null;
    const saved = await client.query(
      `INSERT INTO funding_events(event_id,intent_id,outcome,transaction_id) VALUES($1,$2,$3,$4)
       ON CONFLICT(event_id) DO NOTHING`,
      [
        event.eventId,
        event.intentId,
        event.outcome,
        result instanceof AppError ? null : result?.transactionId,
      ]
    );
    // A different intent can race this one for the global event ID.
    // Abort the entire posting if it won after our initial lookup.
    if (!saved.rowCount) throw new ConflictError('Conflicting provider event');
    return { duplicate: false };
  });
}

export async function compensate(
  user: string,
  original: string,
  input: { idempotencyKey: string; kind: 'refund' | 'reversal'; amountPaise?: number }
) {
  return withTransaction(async client => {
    const tx = (
      await client.query<{ source_wallet_id: string; amount: string; user_id: string }>(
        `SELECT t.source_wallet_id,t.amount,w.user_id FROM transactions t JOIN wallets w ON w.id=t.destination_wallet_id
 LEFT JOIN merchants m ON m.wallet_id=w.id
 WHERE t.id=$1 AND (w.user_id=$2 OR m.owner_id=$2) AND t.type='transfer' AND t.status='completed'
 AND NOT EXISTS(SELECT FROM payment_returns WHERE transaction_id=t.id) FOR NO KEY UPDATE OF t`,
        [original, user]
      )
    ).rows[0];
    if (!tx) throw new NotFoundError('Returnable payment');
    const amount = input.amountPaise ?? Number(tx.amount);
    const args = [original, input.idempotencyKey, input.kind, amount];
    const receipt = async () =>
      (
        await client.query<{
          matches: boolean;
          transactionId: string | null;
          rejection: string | null;
          kind: string;
          createdAt: Date;
        }>(
          `SELECT kind=$3 AND amount=$4 AS matches,transaction_id AS "transactionId",rejection,kind,created_at AS "createdAt" FROM payment_returns WHERE original_id=$1 AND request_key=$2`,
          args
        )
      ).rows[0];
    let row = await receipt();
    if (!row) {
      const used = (
        await client.query<{ total: string }>(
          'SELECT coalesce(sum(amount),0) total FROM payment_returns WHERE original_id=$1 AND transaction_id IS NOT NULL',
          [original]
        )
      ).rows[0]!;
      const posting =
        BigInt(used.total) + BigInt(amount) > BigInt(tx.amount)
          ? null
          : await postOperation(
              client,
              tx.user_id,
              tx.source_wallet_id,
              amount,
              input.kind === 'refund' ? 'Payment refund' : 'Payment reversal'
            );
      await client.query(
        `INSERT INTO payment_returns(original_id,request_key,kind,amount,transaction_id,rejection)
 VALUES($1,$2,$3,$4,$5,$6)`,
        [
          ...args,
          posting instanceof AppError ? null : posting?.transactionId,
          !posting ? 'limit' : posting instanceof AppError ? 'declined' : null,
        ]
      );
      row = await receipt();
    }
    if (!row?.matches) throw new IdempotencyError();
    const { transactionId, rejection, createdAt, kind } = row;
    return {
      originalId: original,
      transactionId,
      kind,
      amountPaise: amount,
      status: rejection ? 'failed' : 'completed',
      rejection,
      createdAt,
    };
  });
}

export async function returnsFor(user: string, id: string) {
  const result = await query(
    `SELECT t.id,t.amount::text, w.id=t.destination_wallet_id AND NOT EXISTS(SELECT FROM payment_returns WHERE transaction_id=t.id) AS "canReturn",
 coalesce((SELECT json_agg(json_build_object('transactionId',transaction_id,'kind',kind,'amountPaise',amount,'createdAt',created_at) ORDER BY created_at)
 FROM payment_returns WHERE original_id=t.id AND transaction_id IS NOT NULL),'[]') AS items
 FROM transactions t JOIN wallets w ON w.id IN (t.source_wallet_id,t.destination_wallet_id)
 LEFT JOIN merchants m ON m.wallet_id=w.id
 WHERE (w.user_id=$1 OR m.owner_id=$1) AND t.id=$2 AND t.status='completed'`,
    [user, id]
  );
  if (!result.rowCount) throw new NotFoundError('Payment');
  return result.rows[0];
}
