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
export async function getWallet(walletId: string): Promise<WalletInfo> {
  const wallet = await getWalletById(walletId);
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
  const rupees = (paise / 100).toFixed(2);
  return `₹${rupees}`;
}