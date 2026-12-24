/**
 * PayFlow Transfer Controller
 *
 * HTTP handlers for transfer operations.
 */

import type { Request, Response } from 'express';
import { executeTransfer } from '../services/transfer.service.js';
import { logger } from '../../../shared/logging/index.js';
import { ValidationError, NotFoundError } from '../../../shared/errors/index.js';

/**
 * POST /api/v1/transfers
 * Initiate a wallet-to-wallet transfer.
 *
 * Request body:
 * {
 *   "idempotencyKey": "unique-client-generated-key",
 *   "toWalletId": "destination-wallet-uuid",
 *   "amountPaise": 10000,
 *   "description": "Optional description"
 * }
 *
 * Response (201):
 * {
 *   "transactionId": "uuid",
 *   "status": "completed",
 *   "fromWallet": { "id": "uuid", "balanceBefore": 50000, "balanceAfter": 40000 },
 *   "toWallet": { "id": "uuid", "balanceBefore": 20000, "balanceAfter": 30000 },
 *   "amountPaise": 10000
 * }
 */
export async function createTransferController(req: Request, res: Response): Promise<void> {
  // fromWalletId comes from authenticated user's wallet
  const userId = req.user?.id;
  if (!userId) {
    throw new ValidationError('User not authenticated');
  }

  // Get the authenticated user's wallet
  const { getOrCreateWallet } = await import('../../wallets/services/wallet.service.js');
  const wallet = await getOrCreateWallet(userId);

  const { idempotencyKey, toWalletId, amountPaise, description } = req.body;

  // Execute transfer
  const result = await executeTransfer({
    idempotencyKey,
    fromWalletId: wallet.id,
    toWalletId,
    amountPaise,
    description,
  });

  // Format response (convert paise to rupees for display if needed)
  // Ensure numeric values are returned as numbers (pg may return BIGINT as string)
  res.status(201).json({
    transactionId: result.transactionId,
    status: result.status,
    fromWallet: {
      id: result.fromWallet.id,
      balanceBeforePaise: Number(result.fromWallet.balanceBefore),
      balanceAfterPaise: Number(result.fromWallet.balanceAfter),
      balanceBefore: formatPaiseToRupees(result.fromWallet.balanceBefore),
      balanceAfter: formatPaiseToRupees(result.fromWallet.balanceAfter),
    },
    toWallet: {
      id: result.toWallet.id,
      balanceBeforePaise: Number(result.toWallet.balanceBefore),
      balanceAfterPaise: Number(result.toWallet.balanceAfter),
      balanceBefore: formatPaiseToRupees(result.toWallet.balanceBefore),
      balanceAfter: formatPaiseToRupees(result.toWallet.balanceAfter),
    },
    amountPaise: Number(result.amountPaise),
    amount: formatPaiseToRupees(result.amountPaise),
  });
}

/**
 * GET /api/v1/transfers/:transactionId
 * Get transfer status and details.
 */
export async function getTransferController(req: Request, res: Response): Promise<void> {
  const { transactionId } = req.params;

  // This would fetch transaction + ledger entries
  // For now, return a placeholder - full implementation can be added later
  res.status(501).json({ error: 'Not implemented yet' });
}

/**
 * GET /api/v1/transfers
 * List transfers for authenticated user's wallet.
 */
export async function listTransfersController(req: Request, res: Response): Promise<void> {
  const userId = req.user?.id;
  if (!userId) {
    throw new ValidationError('User not authenticated');
  }

  // This would fetch user's transactions
  // For now, return a placeholder - full implementation can be added later
  res.status(501).json({ error: 'Not implemented yet' });
}

/**
 * Helper: Convert paise to rupees string (e.g., 10000 -> "100.00")
 */
function formatPaiseToRupees(paise: number): string {
  const rupees = (paise / 100).toFixed(2);
  return rupees;
}