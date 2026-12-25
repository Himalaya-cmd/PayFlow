import { query } from '../../shared/database/index.js';
import { envelope, type Completion, type StoredEvent } from '../../shared/events/payment.js';
import { logger } from '../../shared/logging/index.js';

export interface Claim extends StoredEvent {
  lease_id: string;
  attempts: number;
}

export async function claim(limit = 8) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 32) throw new Error('Invalid batch size');
  // One autocommitted statement. The row locks end before any broker I/O.
  const result = await query<Claim>(
    `WITH due AS (
       SELECT event_id FROM payment_outbox
       WHERE published_at IS NULL AND ready_at <= now()
       ORDER BY ready_at, event_id LIMIT $1 FOR UPDATE SKIP LOCKED
     )
     UPDATE payment_outbox o SET attempts=attempts+1, lease_id=gen_random_uuid(),
       ready_at=clock_timestamp()+interval '60 seconds'
     FROM due WHERE o.event_id=due.event_id RETURNING o.*`,
    [limit]
  );
  return result.rows;
}

export async function finish(row: Claim, published: boolean) {
  const delay = Math.min(300, 2 ** Math.min(9, row.attempts - 1));
  const result = await query(
    `UPDATE payment_outbox SET lease_id=NULL,
       published_at=CASE WHEN $3 THEN clock_timestamp() END,
       ready_at=clock_timestamp()+make_interval(secs => $4)
     WHERE event_id=$1 AND lease_id=$2 AND published_at IS NULL`,
    [row.event_id, row.lease_id, published, delay]
  );
  return result.rowCount === 1;
}

export async function publishBatch(publish: (event: Completion) => Promise<void>, limit = 8) {
  const batch = await claim(limit);
  const results = await Promise.allSettled(
    batch.map(async row => {
      const context = {
        eventId: row.event_id,
        transactionId: row.aggregate_id,
        attempt: row.attempts,
      };
      try {
        await publish(envelope(row));
      } catch {
        logger.warn(context, 'Publish unconfirmed, scheduling retry');
        await finish(row, false);
        return false;
      }
      // A failed SQL acknowledgement leaves a recoverable lease. Never send a second
      // SQL update on an uncertain outcome or overwrite another worker's claim.
      if (!(await finish(row, true))) {
        logger.warn(context, 'Lease replaced after publish');
        return false;
      }
      logger.info(context, 'Publication recorded');
      return true;
    })
  );
  let published = 0;
  for (const result of results) {
    if (result.status === 'rejected') throw new Error('Outbox update failed');
    if (result.value) published++;
  }
  return { claimed: batch.length, published };
}

export async function backlog() {
  return (
    await query(`SELECT count(*) FILTER (WHERE published_at IS NULL) AS pending,
    count(*) FILTER (WHERE lease_id IS NOT NULL AND ready_at>now()) AS leased,
    count(*) FILTER (WHERE published_at IS NULL AND ready_at<=now()) AS due,
    min(occurred_at) FILTER (WHERE published_at IS NULL) AS oldest_pending,
    max(published_at) AS last_published,
    count(*) FILTER (WHERE published_at IS NOT NULL AND NOT EXISTS (
      SELECT FROM notifications n WHERE n.event_id=payment_outbox.event_id
    )) AS published_without_notification,
    (SELECT count(*) FROM notification_dead_letters) AS dead_letters,
    (SELECT max(created_at) FROM notifications) AS last_notification FROM payment_outbox`)
  ).rows[0];
}

export async function replay(eventId: string, publish: (event: Completion) => Promise<void>) {
  const row = (
    await query<StoredEvent>(
      'SELECT * FROM payment_outbox WHERE event_id=$1 AND published_at IS NOT NULL',
      [eventId]
    )
  ).rows[0];
  if (!row) throw new Error('No published completion for replay');
  await publish(envelope(row));
  logger.info({ eventId: row.event_id, transactionId: row.aggregate_id }, 'Replayed completion');
}
