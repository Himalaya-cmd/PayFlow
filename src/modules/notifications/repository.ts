import { query } from '../../shared/database/index.js';
import type { Completion } from '../../shared/events/payment.js';

// Distinguish quiet periods from a live stream which no longer fetches.
// A quarantined record requires explicit review, never a restart loop.
export async function overdueReceipt() {
  const result = await query(`SELECT 1 FROM payment_outbox o
    WHERE o.published_at < now() - interval '20 seconds'
      AND NOT EXISTS (SELECT FROM notifications n WHERE n.event_id=o.event_id)
      AND NOT EXISTS (SELECT FROM notification_dead_letters d
        WHERE d.event_id=o.event_id AND d.aggregate_id=o.aggregate_id AND d.reason='retries_exhausted')
    LIMIT 1`);
  return result.rowCount === 1;
}

// Only an authoritative, matching completion can select a recipient.
// The event PK is also the deduplication key, including on concurrent replays.
export async function persistNotification(event: Completion) {
  const result = await query<{ matched: boolean; inserted: boolean }>(
    `WITH verified AS (
       SELECT o.event_id,w.user_id FROM payment_outbox o
       JOIN payment_requests p ON p.transaction_id=o.aggregate_id
       JOIN wallets w ON w.id=p.destination_wallet_id
       WHERE o.event_id=$1 AND o.aggregate_id=$2 AND o.amount_paise=$3 AND p.amount=o.amount_paise
         AND date_trunc('milliseconds',o.occurred_at)=$4 AND o.event_type=$5 AND o.schema_version=$6
     ), receipt AS (
       INSERT INTO notifications(event_id,user_id)
       SELECT event_id,user_id FROM verified ON CONFLICT (event_id) DO NOTHING RETURNING event_id
     )
     SELECT EXISTS(SELECT FROM verified) AS matched, EXISTS(SELECT FROM receipt) AS inserted`,
    [
      event.eventId,
      event.aggregateId,
      event.payload.amountPaise,
      event.occurredAt,
      event.eventType,
      event.schemaVersion,
    ]
  );
  const outcome = result.rows[0]!;
  if (!outcome.matched) return 'unknown_completion';
  return outcome.inserted ? 'created' : 'duplicate';
}

export interface Position {
  topic: string;
  partition: number;
  offset: bigint;
}

export async function quarantine(
  record: Position,
  eventId: string | null,
  aggregateId: string | null,
  reason: 'invalid_event' | 'unknown_completion' | 'retries_exhausted',
  digest: string
) {
  await query(
    `INSERT INTO notification_dead_letters
    (topic,partition_id,record_offset,event_id,aggregate_id,reason,value_sha256)
    VALUES ($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
    [record.topic, record.partition, record.offset.toString(), eventId, aggregateId, reason, digest]
  );
}

export async function findNotifications(
  userId: string,
  limit: number,
  offset: number,
  id?: string
) {
  const rows = await query<{
    eventId: string;
    transactionId: string;
    amountPaise: string;
    createdAt: Date;
  }>(
    `SELECT n.event_id AS "eventId", o.aggregate_id AS "transactionId",
            o.amount_paise AS "amountPaise", n.created_at AS "createdAt"
     FROM notifications n JOIN payment_outbox o USING(event_id)
     WHERE n.user_id=$1 AND ($2::uuid IS NULL OR n.event_id=$2)
     ORDER BY n.created_at DESC,n.event_id DESC LIMIT $3 OFFSET $4`,
    [userId, id ?? null, limit, offset]
  );
  return rows.rows.map(row => ({
    ...row,
    type: 'payment.received',
    amountPaise: Number(row.amountPaise),
  }));
}
