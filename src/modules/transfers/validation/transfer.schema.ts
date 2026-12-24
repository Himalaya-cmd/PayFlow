/**
 * PayFlow Transfer Validation Schemas
 *
 * Zod schemas for transfer request validation.
 */

import { z } from 'zod';

/**
 * Schema for initiating a transfer.
 * - idempotencyKey: Client-generated unique key to prevent duplicate transfers
 * - fromWalletId: Source wallet UUID (authenticated user's wallet)
 * - toWalletId: Destination wallet UUID
 * - amountPaise: Amount in paise (INR minor units), must be positive integer
 * - description: Optional description
 */
export const transferSchema = z.object({
  body: z.object({
    idempotencyKey: z.string().min(1).max(255, 'Idempotency key must be 1-255 characters'),
    toWalletId: z.string().uuid('Invalid destination wallet ID'),
    amountPaise: z.number().safe().int().positive('Amount must be a positive integer in paise'),
    description: z.string().max(500, 'Description too long').optional(),
  }),
});

/**
 * Schema for getting transfer status by ID.
 */
export const getTransferSchema = z.object({
  params: z.object({
    transactionId: z.string().uuid('Invalid transaction ID'),
  }),
});

export type TransferInput = z.infer<typeof transferSchema>['body'];
export type GetTransferParams = z.infer<typeof getTransferSchema>['params'];