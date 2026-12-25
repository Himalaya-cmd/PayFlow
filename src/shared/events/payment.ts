import { z } from 'zod';

export const completionSchema = z
  .object({
    eventId: z.string().uuid(),
    eventType: z.literal('payment.completed'),
    schemaVersion: z.literal(1),
    aggregateId: z.string().uuid(),
    occurredAt: z.string().datetime({ precision: 3 }),
    payload: z.object({ amountPaise: z.number().int().positive().safe() }).strict(),
  })
  .strict();

export type Completion = z.infer<typeof completionSchema>;

export interface StoredEvent {
  event_id: string;
  aggregate_id: string;
  event_type: string;
  schema_version: number;
  occurred_at: Date;
  amount_paise: string;
}

// Build from an allowlist. Never serialize the entire DB row.
export function envelope(row: StoredEvent): Completion {
  return completionSchema.parse({
    eventId: row.event_id,
    eventType: row.event_type,
    schemaVersion: row.schema_version,
    aggregateId: row.aggregate_id,
    occurredAt: row.occurred_at.toISOString(),
    payload: { amountPaise: Number(row.amount_paise) },
  });
}
