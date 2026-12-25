import type { PoolClient } from 'pg';
import { security } from '../../../shared/config/security.js';
import type { TransferInput } from '../validation/transfer.schema.js';

// Called only for a pending intent after acquiring the source wallet lock.
// READ COMMITTED gives this statement a fresh snapshot after lock contention.
export async function allowedByPolicy(client: PoolClient, source: string, input: TransferInput) {
  const policy = security.fraud;
  const decision = await client.query<{ rule: string }>(
    `
    WITH recent AS (
      SELECT count(*) FILTER(WHERE state='completed') AS payments,
             count(*) FILTER(WHERE state='failed') AS failures,
             coalesce(sum(amount) FILTER(WHERE state='completed'),0) AS total
      FROM payment_requests WHERE source_wallet_id=$1
        AND resolved_at>statement_timestamp()-make_interval(secs=>$3)
    )
    INSERT INTO fraud_decisions(source_wallet_id,idempotency_key,rule,prior_payments,prior_failures,prior_paise,policy)
    SELECT $1,$2,CASE
      WHEN $4::bigint > $5::bigint THEN 'large'
      WHEN failures >= $6 THEN 'failures'
      WHEN payments >= $7 THEN 'frequency'
      WHEN total + $4::bigint > $8::bigint THEN 'velocity'
      ELSE 'allow' END,
      payments,failures,total,$9
    FROM recent RETURNING rule`,
    [
      source,
      input.idempotencyKey,
      policy.windowSeconds,
      input.amountPaise,
      policy.largePaise,
      policy.maxFailures,
      policy.maxPayments,
      policy.velocityPaise,
      policy,
    ]
  );
  return decision.rows[0]?.rule === 'allow';
}
