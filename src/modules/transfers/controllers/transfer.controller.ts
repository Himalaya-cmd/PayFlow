import type { Request, Response } from 'express';
import { executeTransfer, getTransferById, getTransfers } from '../services/transfer.service.js';
import type { HistoryQuery, TransferInput } from '../validation/transfer.schema.js';
import { formatPaise } from '../../wallets/services/wallet.service.js';
import { AuthenticationError, ValidationError } from '../../../shared/errors/index.js';

function userId(req: Request) {
  if (!req.user) throw new AuthenticationError();
  return req.user.id;
}

export async function createTransferController(req: Request, res: Response): Promise<void> {
  const input = req.body as TransferInput;
  const { transactionId, sourceId, balanceAfter } = await executeTransfer(userId(req), input);
  const balanceBefore = Number(BigInt(balanceAfter) + BigInt(input.amountPaise));
  res.status(201).json({
    transactionId,
    status: 'completed',
    fromWallet: {
      id: sourceId,
      balanceBeforePaise: balanceBefore,
      balanceAfterPaise: balanceAfter,
      balanceBefore: formatPaise(balanceBefore),
      balanceAfter: formatPaise(balanceAfter),
    },
    toWallet: { id: input.toWalletId },
    amountPaise: input.amountPaise,
    amount: formatPaise(input.amountPaise),
  });
}

export async function getTransferController(req: Request, res: Response): Promise<void> {
  const id = req.params['transactionId'];
  if (!id) throw new ValidationError('Transaction ID required');
  res.json(await getTransferById(userId(req), id));
}

export async function listTransfersController(req: Request, res: Response): Promise<void> {
  const page = req.query as unknown as HistoryQuery;
  const transfers = await getTransfers(userId(req), page);
  res.json({ transfers, limit: page.limit, offset: page.offset });
}
