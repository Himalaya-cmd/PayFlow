/**
 * PayFlow Wallet Controller
 *
 * HTTP request handlers for wallet endpoints.
 */

import type { Request, Response, RequestHandler } from 'express';
import { asyncHandler } from '../../../shared/middleware/index.js';
import { getOrCreateWallet, getWallet, formatBalance } from '../services/wallet.service.js';

/**
 * GET /wallet
 * Get authenticated user's wallet.
 */
export const getWalletController: RequestHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ error: { code: 'AUTHENTICATION_ERROR', message: 'Not authenticated' } });
    return;
  }

  const wallet = await getOrCreateWallet(userId);

  res.json({
    wallet: {
      id: wallet.id,
      balance: wallet.balance,
      balanceFormatted: formatBalance(wallet.balance),
      currency: wallet.currency,
    },
  });
});

/**
 * GET /wallet/:walletId
 * Get wallet by ID (for authorized access).
 */
export const getWalletByIdController: RequestHandler = asyncHandler(async (req: Request, res: Response) => {
  const walletId = req.params['walletId'];
  if (!walletId) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Wallet ID required' } });
    return;
  }

  if (!req.user) {
    res.status(401).json({ error: { code: 'AUTHENTICATION_ERROR', message: 'Not authenticated' } });
    return;
  }
  const wallet = await getWallet(walletId, req.user.id);
  res.json({
    wallet: {
      id: wallet.id,
      balance: wallet.balance,
      balanceFormatted: formatBalance(wallet.balance),
      currency: wallet.currency,
    },
  });
});