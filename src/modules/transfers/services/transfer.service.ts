import type { PoolClient } from 'pg';
import { randomUUID } from 'node:crypto';
import { allowedByPolicy } from '../repositories/fraud.repository.js';
import { withTransaction } from '../../../shared/database/index.js';
import {
  InsufficientFundsError,
  AppError,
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
  updateTransactionStatus,
  createLedgerEntry,
  getDebitSnapshot,
  participantTransfers,
} from '../repositories/transfer.repository.js';

import {
  admitPayment,
  lockPayment,
  resolvePayment,
  type FailureCode,
} from '../repositories/payment.repository.js';

function rejection(code: FailureCode, available?: number) {
  switch (code) {
    case 'risk':
      return new AppError('Payment declined by policy', 422, 'PAYMENT_BLOCKED');
    case 'missing':
      return new NotFoundError('Destination wallet');
    case 'self':
      return new BusinessRuleError('Cannot transfer to the same wallet');
    case 'currency':
      return new BusinessRuleError('Wallet currencies differ');
    case 'overflow':
      return new BusinessRuleError('Transfer exceeds supported balance range');
    case 'insufficient':
      if (available === undefined) throw new Error('Missing rejection snapshot');
      return new InsufficientFundsError();
  }
}

async function processPayment(userId: string, input: TransferInput) {
  const { sourceId, receipt } = await admitPayment(userId, input);
  if (receipt)
    return {
      sourceId,
      transactionId: receipt.transactionId,
      balanceAfter: parseBalance(receipt.balance),
    };
  return withTransaction(async client => {
    await client.query('SET TRANSACTION ISOLATION LEVEL READ COMMITTED');
    return settle(client, userId, input, sourceId);
  });
}

// The calling intent/return owns idempotency and the outer transaction.
export async function postOperation(
  client: PoolClient,
  userId: string,
  toWalletId: string,
  amountPaise: number,
  description: string,
  treasury = false
) {
  return settle(
    client,
    userId,
    { toWalletId, amountPaise, description, idempotencyKey: randomUUID() },
    undefined,
    treasury
  );
}

async function settle(
  client: PoolClient,
  userId: string,
  input: TransferInput,
  admitted?: string,
  treasury = false
) {
  const { source, destination } = await lockTransferWallets(client, userId, input.toWalletId);
  if (!source) throw new NotFoundError('Source wallet');
  const sourceId = admitted ?? source.id;
  if (!admitted)
    await client.query(
      `INSERT INTO payment_requests(source_wallet_id,idempotency_key,destination_wallet_id,amount,description) VALUES($1,$2,$3,$4,$5)`,
      [sourceId, input.idempotencyKey, input.toWalletId, input.amountPaise, input.description]
    );
  if (source.id !== sourceId) throw new NotFoundError('Source wallet');
  const payment = await lockPayment(client, sourceId, input.idempotencyKey);
  if (payment.state === 'completed') {
    if (!payment.transaction_id) throw new Error('Missing transaction');
    const after = await getDebitSnapshot(client, payment.transaction_id, sourceId);
    return { transactionId: payment.transaction_id, sourceId, balanceAfter: parseBalance(after) };
  }
  if (payment.state === 'failed') {
    if (!payment.failure_code) throw new Error('Missing failure reason');
    return rejection(
      payment.failure_code,
      payment.available === null ? undefined : parseBalance(payment.available)
    );
  }

  // Return the decision so the wrapper commits it before Express receives the error.
  async function reject(failure: FailureCode, available?: number) {
    await resolvePayment(client, sourceId, input.idempotencyKey, { failure, available });
    return rejection(failure, available);
  }
  if (!treasury && !(await allowedByPolicy(client, sourceId, input))) return reject('risk');
  if (
    admitted &&
    (
      await client.query(
        'SELECT FROM treasury WHERE wallet_id=$1 UNION ALL SELECT FROM merchants WHERE wallet_id=$1',
        [input.toWalletId]
      )
    ).rowCount
  )
    return reject('missing');
  if (!destination) return reject('missing');
  if (source.id === destination.id) return reject('self');
  if (source.currency !== destination.currency) return reject('currency');
  if (source.balance < input.amountPaise) return reject('insufficient', source.balance);
  if (BigInt(destination.balance) + BigInt(input.amountPaise) > BigInt(Number.MAX_SAFE_INTEGER)) {
    return reject('overflow');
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

  await resolvePayment(client, sourceId, input.idempotencyKey, { transactionId: transaction.id });
  return { transactionId: transaction.id, sourceId: source.id, balanceAfter: fromBalanceAfter };
}

function isTransientFailure(error: unknown): boolean {
  if (!(error instanceof Error)) return false;
  if ('code' in error && typeof error.code === 'string') {
    // PostgreSQL connection, rollback, resource, shutdown, lock and timeout errors.
    return /^(08|40|53|57P0|55P03|57014|ECONN|EPIPE|ETIMEDOUT)/.test(error.code);
  }
  return /^(Connection terminated|timeout exceeded when trying to connect|Connection terminated due to connection timeout)/i.test(
    error.message
  );
}

export async function executeTransfer(userId: string, input: TransferInput) {
  try {
    const result = await processPayment(userId, input);
    if (result instanceof AppError) throw result;
    return result;
  } catch (error) {
    if (error instanceof AppError) throw error;
    // A lost commit acknowledgement has an unknown outcome. Never persist a failure here.
    if (isTransientFailure(error)) {
      throw new AppError(
        'Retry with the same key and payment details',
        503,
        'PAYMENT_RETRY_REQUIRED'
      );
    }
    throw error;
  }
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
