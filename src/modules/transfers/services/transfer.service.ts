import { withTransaction } from '../../../shared/database/index.js';
import {
  InsufficientFundsError,
  IdempotencyError,
  NotFoundError,
  BusinessRuleError,
} from '../../../shared/errors/index.js';
import {
  lockTransferWallets,
  parseBalance,
  updateBalance,
} from '../../wallets/repositories/wallet.repository.js';
import type { TransferInput, HistoryQuery } from '../validation/transfer.schema.js';
import {
  createTransaction,
  findTransactionByIdempotencyKey,
  updateTransactionStatus,
  createLedgerEntry,
  getDebitSnapshot,
  participantTransfers,
} from '../repositories/transfer.repository.js';

export async function executeTransfer(userId: string, input: TransferInput) {
  return withTransaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    const { source, destination } = await lockTransferWallets(client, userId, input.toWalletId);
    if (!source) throw new NotFoundError('Source wallet');

    // READ COMMITTED gives this statement a fresh snapshot after the lock wait.
    const prior = await findTransactionByIdempotencyKey(client, source.id, input.idempotencyKey);
    if (prior) {
      if (
        prior.type !== 'transfer' ||
        prior.status !== 'completed' ||
        prior.destination_wallet_id !== input.toWalletId ||
        BigInt(prior.amount) !== BigInt(input.amountPaise) ||
        (prior.description?.trim() || undefined) !== input.description
      ) {
        throw new IdempotencyError(input.idempotencyKey);
      }
      const after = await getDebitSnapshot(client, prior.id, source.id);
      return { transactionId: prior.id, sourceId: source.id, balanceAfter: parseBalance(after) };
    }

    if (!destination) throw new NotFoundError('Destination wallet');
    if (source.id === destination.id)
      throw new BusinessRuleError('Cannot transfer to the same wallet');
    if (source.currency !== destination.currency)
      throw new BusinessRuleError('Wallet currencies differ');
    if (source.balance < input.amountPaise) {
      throw new InsufficientFundsError(source.balance, input.amountPaise);
    }
    if (BigInt(destination.balance) + BigInt(input.amountPaise) > BigInt(Number.MAX_SAFE_INTEGER)) {
      throw new BusinessRuleError('Transfer exceeds supported balance range');
    }

    const transaction = await createTransaction(client, {
      idempotencyKey: input.idempotencyKey,
      sourceWalletId: source.id,
      destinationWalletId: destination.id,
      amount: input.amountPaise,
      type: 'transfer',
      description: input.description,
    });

    const fromWalletAfterDebit = await updateBalance(client, source.id, -input.amountPaise);
    const fromBalanceAfter = fromWalletAfterDebit.balance;

    // Create debit ledger entry
    await createLedgerEntry(client, {
      transactionId: transaction.id,
      walletId: source.id,
      entryType: 'debit',
      amount: input.amountPaise,
      balanceAfter: fromBalanceAfter,
    });

    const toWalletAfterCredit = await updateBalance(client, destination.id, input.amountPaise);
    const toBalanceAfter = toWalletAfterCredit.balance;

    // Create credit ledger entry
    await createLedgerEntry(client, {
      transactionId: transaction.id,
      walletId: destination.id,
      entryType: 'credit',
      amount: input.amountPaise,
      balanceAfter: toBalanceAfter,
    });

    await updateTransactionStatus(client, transaction.id, 'completed');

    return { transactionId: transaction.id, sourceId: source.id, balanceAfter: fromBalanceAfter };
  });
}

export async function getTransfers(userId: string, page: HistoryQuery, transactionId?: string) {
  const rows = await participantTransfers(userId, page.limit, page.offset, transactionId);
  return rows.map(row => ({
    transactionId: row.id,
    status: row.status,
    amountPaise: parseBalance(row.amount),
    direction: row.direction,
    fromWallet: { id: row.source_wallet_id },
    toWallet: { id: row.destination_wallet_id },
    description: row.description,
    createdAt: row.created_at,
    completedAt: row.completed_at,
  }));
}

export async function getTransferById(userId: string, transactionId: string) {
  const [transfer] = await getTransfers(userId, { limit: 1, offset: 0 }, transactionId);
  if (!transfer) throw new NotFoundError('Transfer');
  return transfer;
}
