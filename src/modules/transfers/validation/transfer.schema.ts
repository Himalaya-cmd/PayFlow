import { z } from 'zod';

const uuid = z.string().uuid().toLowerCase();
const text = z
  .string()
  .trim()
  .refine(value => !/[\0\uD800-\uDFFF]/u.test(value), 'Invalid character');

export const transferSchema = z.object({
  body: z.object({
    idempotencyKey: text.pipe(z.string().min(1).max(255)),
    toWalletId: uuid,
    amountPaise: z.number().int().positive().safe(),
    description: text
      .pipe(z.string().max(500))
      .optional()
      .transform(value => value || undefined),
  }),
});

export const getTransferSchema = z.object({ params: z.object({ transactionId: uuid }) });

const decimal = z.string().regex(/^\d+$/).transform(Number);
export const historySchema = z.object({
  query: z
    .object({
      limit: decimal.pipe(z.number().int().min(1).max(100)).prefault('20'),
      offset: decimal.pipe(z.number().int().min(0).max(100000)).prefault('0'),
    })
    .strict(),
});

export type TransferInput = z.infer<typeof transferSchema>['body'];
export type HistoryQuery = z.infer<typeof historySchema>['query'];
