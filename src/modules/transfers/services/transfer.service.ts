/**
 * PayFlow Transfer Service
 *
 * Business logic for wallet-to-wallet transfers with double-entry ledger.
 * Implements atomic transfers with concurrency safety and idempotency.
 */

import { withTransaction } from '../../../shared/database/index.js';
import { logger } from '../../../shared/logging/index.js';
import {
  createTransaction,
  findTransactionByIdempotencyKey,
  updateTransactionStatus,
  createLedgerEntry,
  lockWalletsForTransfer,
} from '../repositories/transfer.repository.js';
import { updateBalance, getWalletById } from '../../wallets/repositories/wallet.repository.js';
import { InsufficientFundsError, IdempotencyError, NotFoundError, BusinessRuleError } from '../../../shared/errors/index.js';

export interface TransferInput {
  idempotencyKey: string;
  fromWalletId: string;
  toWalletId: string;
  amountPaise: number; // amount in paise (INR minor units)
  description?: string;
}

export interface TransferResult {
  transactionId: string;
  status: 'pending' | 'completed' | 'failed';
  fromWallet: {
    id: string;
    balanceBefore: number;
    balanceAfter: number;
  };
  toWallet: {
    id: string;
    balanceBefore: number;
    balanceAfter: number;
  };
  amountPaise: number;
}

/**
 * Execute a wallet-to-wallet transfer with double-entry ledger.
 *
 * This function:
 * 1. Checks idempotency key (returns existing transaction if found)
 * 2. Locks both wallets in consistent order (prevents deadlocks)
 * 3. Validates source wallet has sufficient balance
 * 4. Creates transaction record (PENDING)
 * 5. Debits source wallet, creates debit ledger entry
 * 6. Credits destination wallet, creates credit ledger entry
 * 7. Marks transaction COMPLETED
 * 8. All operations happen atomically in a single DB transaction
 *
 * @throws InsufficientFundsError - if source wallet balance < amount
 * @throws IdempotencyError - if idempotency key exists with different params
 * @throws NotFoundError - if wallet not found
 * @throws BusinessRuleError - if trying to transfer to self or invalid amount
 */
export async function executeTransfer(input: TransferInput): Promise<TransferResult> {
  // Validate inputs
  if (input.amountPaise <= 0) {
    throw new BusinessRuleError('Transfer amount must be positive');
  }

  if (input.fromWalletId === input.toWalletId) {
    throw new BusinessRuleError('Cannot transfer to the same wallet');
  }

  return await withTransaction(async (client) => {
    // Step 1: Check idempotency - return existing transaction if found
    const existingTx = await findTransactionByIdempotencyKey(client, input.idempotencyKey);
    if (existingTx) {
      // Verify the existing transaction matches the current request
      if (
        existingTx.source_wallet_id !== input.fromWalletId ||
        existingTx.destination_wallet_id !== input.toWalletId ||
        existingTx.amount !== input.amountPaise
      ) {
        throw new IdempotencyError(input.idempotencyKey);
      }
      // Return existing transaction result
      logger.info({ idempotencyKey: input.idempotencyKey, transactionId: existingTx.id }, 'Idempotent transfer request');
      return {
        transactionId: existingTx.id,
        status: existingTx.status,
        fromWallet: { id: input.fromWalletId, balanceBefore: 0, balanceAfter: 0 },
        toWallet: { id: input.toWalletId, balanceBefore: 0, balanceAfter: 0 },
        amountPaise: input.amountPaise,
      };
    }

    // Step 2: Lock both wallets in consistent order to prevent deadlocks
    await lockWalletsForTransfer(client, input.fromWalletId, input.toWalletId);

    // Step 3: Get current wallet balances (after locks acquired)
    const fromWallet = await getWalletById(input.fromWalletId);
    const toWallet = await getWalletById(input.toWalletId);

    if (!fromWallet) {
      throw new NotFoundError('Source wallet not found');
    }
    if (!toWallet) {
      throw new NotFoundError('Destination wallet not found');
    }

    const fromBalanceBefore = fromWallet.balance;
    const toBalanceBefore = toWallet.balance;

    // Step 4: Check sufficient funds
    if (fromBalanceBefore < input.amountPaise) {
      throw new InsufficientFundsError(fromBalanceBefore, input.amountPaise);
    }

    // Step 5: Create transaction record (PENDING)
    const transaction = await createTransaction(client, {
      idempotencyKey: input.idempotencyKey,
      sourceWalletId: input.fromWalletId,
      destinationWalletId: input.toWalletId,
      amount: input.amountPaise,
      type: 'transfer',
      description: input.description,
    });

    try {
      // Step 6: Debit source wallet
      const fromWalletAfterDebit = await updateBalance(client, input.fromWalletId, -input.amountPaise);
      const fromBalanceAfter = fromWalletAfterDebit.balance;

      // Create debit ledger entry
      await createLedgerEntry(client, {
        transactionId: transaction.id,
        walletId: input.fromWalletId,
        entryType: 'debit',
        amount: input.amountPaise,
        balanceAfter: fromBalanceAfter,
      });

      // Step 7: Credit destination wallet
      const toWalletAfterCredit = await updateBalance(client, input.toWalletId, input.amountPaise);
      const toBalanceAfter = toWalletAfterCredit.balance;

      // Create credit ledger entry
      await createLedgerEntry(client, {
        transactionId: transaction.id,
        walletId: input.toWalletId,
        entryType: 'credit',
        amount: input.amountPaise,
        balanceAfter: toBalanceAfter,
      });

      // Step 8: Mark transaction COMPLETED
      await updateTransactionStatus(client, transaction.id, 'completed');

      logger.info(
        {
          transactionId: transaction.id,
          fromWalletId: input.fromWalletId,
          toWalletId: input.toWalletId,
          amountPaise: input.amountPaise,
        },
        'Transfer completed successfully'
      );

      return {
        transactionId: transaction.id,
        status: 'completed',
        fromWallet: {
          id: input.fromWalletId,
          balanceBefore: fromBalanceBefore,
          balanceAfter: fromBalanceAfter,
        },
        toWallet: {
          id: input.toWalletId,
          balanceBefore: toBalanceBefore,
          balanceAfter: toBalanceAfter,
        },
        amountPaise: input.amountPaise,
      };
    } catch (error) {
      // If any step fails, mark transaction as FAILED
      await updateTransactionStatus(client, transaction.id, 'failed');
      logger.error({ transactionId: transaction.id, error }, 'Transfer failed, transaction marked failed');
      throw error;
    }
  });
}

/**
 * Get transfer/transaction by ID with ledger entries.
 */
export async function getTransferById(transactionId: string) {
  // This would fetch transaction + ledger entries
  // Implementation can be added when needed for transaction history
  return null;
}