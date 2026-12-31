import { createHmac } from 'node:crypto';
import { query } from '../../shared/database/index.js';

interface Job {
  id: string;
  lease: string;
  signing_key: string;
  payload: Record<string, unknown>;
}
// One installation-controlled simulator endpoint. Never accept URLs from HTTP input.
export async function deliver(endpoint: URL) {
  const job = (
    await query<Job>(`WITH claim AS (
 UPDATE merchant_deliveries SET lease=gen_random_uuid(),due_at=clock_timestamp()+interval '30 seconds'
 WHERE id=(SELECT id FROM merchant_deliveries WHERE delivered_at IS NULL AND dead_at IS NULL AND due_at<=clock_timestamp()
 ORDER BY due_at,id FOR UPDATE SKIP LOCKED LIMIT 1) RETURNING *)
 SELECT d.id,d.lease,m.signing_key,json_build_object('id',d.id,'orderId',o.id,'reference',o.reference,'merchantId',m.id,'type',d.kind,'transactionId',t.id,'amountPaise',t.amount) payload
 FROM claim d JOIN merchant_orders o ON d.order_id=o.id JOIN merchants m ON m.id=o.merchant_id JOIN transactions t ON t.id=d.transaction_id`)
  ).rows[0];
  if (!job) return false;
  const body = JSON.stringify(job.payload);
  const timestamp = String(Math.floor(Date.now() / 1000));
  const signature = createHmac('sha256', job.signing_key)
    .update(timestamp + '.' + body)
    .digest('hex');
  let ok = false;
  try {
    const response = await fetch(endpoint, {
      method: 'POST',
      body,
      headers: {
        'Content-Type': 'application/json',
        'PayFlow-Timestamp': timestamp,
        'PayFlow-Signature': signature,
      },
      redirect: 'error',
      signal: AbortSignal.timeout(4000),
    });
    ok = response.ok;
    await response.body?.cancel();
  } catch {
    /* A timeout can mean delivery. Retain the event id for deduplication. */
  }
  await query(
    `UPDATE merchant_deliveries SET lease=NULL,attempts=attempts+1,
 delivered_at=CASE WHEN $3 THEN clock_timestamp() END,
 dead_at=CASE WHEN NOT $3 AND attempts>=4 THEN clock_timestamp() END,
 due_at=clock_timestamp()+make_interval(secs=>power(2,attempts))
 WHERE id=$1 AND lease=$2`,
    [job.id, job.lease, ok]
  );
  return true;
}
