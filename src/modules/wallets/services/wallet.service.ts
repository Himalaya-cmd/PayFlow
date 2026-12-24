/**
 * PayFlow Wallet Service
 *
 * Business logic for wallet operations.
 */

import { getWalletByUserId, getWalletById, getBalance } from '../repositories/wallet.repository.js';
import { NotFoundError } from '../../../shared/errors/index.js';

export interface WalletInfo {
  id: string;
  userId: string;
  balance: number; // in paise
  currency: string;
}

/**
 * Get wallet for a user (creates if doesn't exist).
 */
export async function getOrCreateWallet(userId: string): Promise<WalletInfo> {
  let wallet = await getWalletByUserId(userId);

  if (!wallet) {
    // This should not happen if wallet is created during registration
    // But we handle it gracefully
    const { createWallet } = await import('../repositories/wallet.repository.js');
    wallet = await createWallet(null, { userId });
  }

  return {
    id: wallet.id,
    userId: wallet.user_id,
    balance: wallet.balance,
    currency: wallet.currency,
  };
}

/**
 * Get wallet by wallet ID.
 */
export async function getWallet(walletId: string, userId: string): Promise<WalletInfo> {
  const wallet = await getWalletById(walletId);
  if (!wallet || wallet.user_id !== userId) {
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
 * Get wallet balance.
 */
export async function getWalletBalance(walletId: string): Promise<number> {
  const balance = await getBalance(walletId);
  if (balance === null) {
    throw new NotFoundError('Wallet');
  }
  return balance;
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
