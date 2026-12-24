/**
 * PayFlow Transfer Routes
 */

import { Router } from 'express';
import { createTransferController } from '../controllers/transfer.controller.js';
import { transferSchema } from '../validation/transfer.schema.js';
import { validate } from '../../../shared/middleware/validate.js';
import { authenticate } from '../../auth/middleware/auth.middleware.js';
import { asyncHandler } from '../../../shared/middleware/asyncHandler.js';

const router = Router();

/**
 * @openapi
 * /transfers:
 *   post:
 *     summary: Initiate a wallet-to-wallet transfer
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [idempotencyKey, toWalletId, amountPaise]
 *             properties:
 *               idempotencyKey:
 *                 type: string
 *                 minLength: 1
 *                 maxLength: 255
 *                 description: Client-generated unique key for idempotency
 *               toWalletId:
 *                 type: string
 *                 format: uuid
 *                 description: Destination wallet UUID
 *               amountPaise:
 *                 type: integer
 *                 minimum: 1
 *                 description: Amount in paise (INR minor units)
 *               description:
 *                 type: string
 *                 maxLength: 500
 *                 description: Optional transfer description
 *     responses:
 *       201:
 *         description: Transfer completed successfully
 *       400:
 *         description: Validation error or insufficient funds
 *       401:
 *         description: Not authenticated
 *       404:
 *         description: Wallet not found
 *       409:
 *         description: Idempotency key conflict
 */
// eslint-disable-next-line @typescript-eslint/no-misused-promises
router.post('/', authenticate, validate(transferSchema), asyncHandler(createTransferController));

/**
 * @openapi
 * /transfers/:transactionId:
 *   get:
 *     summary: Get transfer details by transaction ID
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - name: transactionId
 *         in: path
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Transfer details
 *       401:
 *         description: Not authenticated
 *       404:
 *         description: Transfer not found
 */
// eslint-disable-next-line @typescript-eslint/no-misused-promises
router.get('/:transactionId', authenticate, async (req, res) => {
  res.status(501).json({ error: 'Not implemented yet' });
});

/**
 * @openapi
 * /transfers:
 *   get:
 *     summary: List transfers for authenticated user
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: List of transfers
 *       401:
 *         description: Not authenticated
 */
// eslint-disable-next-line @typescript-eslint/no-misused-promises
router.get('/', authenticate, async (req, res) => {
  res.status(501).json({ error: 'Not implemented yet' });
});

export default router;