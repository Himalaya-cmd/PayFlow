import { z } from 'zod';
import { validate } from '../../../shared/middleware/validate.js';
/**
 * PayFlow Wallet Routes
 */

import { Router } from 'express';
import { getWalletController, getWalletByIdController } from '../controllers/wallet.controller.js';
import { authenticate } from '../../auth/middleware/auth.middleware.js';

const router = Router();

/**
 * @openapi
 * /wallet:
 *   get:
 *     summary: Get authenticated user's wallet
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: Wallet info with balance
 *       401:
 *         description: Not authenticated
 */
router.get('/', authenticate, getWalletController);

/**
 * @openapi
 * /wallet/:walletId:
 *   get:
 *     summary: Get wallet by ID
 *     security:
 *       - bearerAuth: []
 *     parameters:
 *       - in: path
 *         name: walletId
 *         required: true
 *         schema:
 *           type: string
 *           format: uuid
 *     responses:
 *       200:
 *         description: Wallet info
 *       401:
 *         description: Not authenticated
 *       404:
 *         description: Wallet not found
 */
router.get('/:walletId', authenticate, validate(z.object({ params: z.object({ walletId: z.string().uuid() }) })), getWalletByIdController);

export default router;