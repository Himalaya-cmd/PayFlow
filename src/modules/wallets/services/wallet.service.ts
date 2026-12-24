/**
 * PayFlow Wallet Service
 *
 * Business logic for wallet operations.
 */

import { getWalletByUserId } from '../repositories/wallet.repository.js';
import { NotFoundError } from '../../../shared/errors/index.js';

export interface WalletInfo {
  id: string;
  userId: string;
  balance: number; // in paise
  currency: string;
}

export async function getWallet(userId: string, walletId?: string): Promise<WalletInfo> {
  const wallet = await getWalletByUserId(userId, walletId);
  if (!wallet) {
    throw new NotFoundError('Wallet');
  }

  return {
    id: wallet.id,
    userId: wallet.user_id,
    balance: wallet.balance,
    currency: wallet.currency,
  };
}

/**
 * Format balance for display (paise to rupees string).
 */
export function formatBalance(paise: number): string {
  return `₹${formatPaise(paise)}`;
}

export function formatPaise(paise: number): string {
  if (!Number.isSafeInteger(paise) || paise < 0) throw new RangeError('Invalid wallet balance');
  const digits = String(paise).padStart(3, '0');
  return `${digits.slice(0, -2)}.${digits.slice(-2)}`;
}
