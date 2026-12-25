import {throttle} from '../../../shared/middleware/security.js';
import { Router } from 'express';
import {
  createTransferController,
  getTransferController,
  listTransfersController,
} from '../controllers/transfer.controller.js';
import { transferSchema, getTransferSchema, historySchema } from '../validation/transfer.schema.js';
import { validate } from '../../../shared/middleware/validate.js';
import { authenticate } from '../../auth/middleware/auth.middleware.js';
import { asyncHandler } from '../../../shared/middleware/asyncHandler.js';

const router = Router();
router.use(authenticate);
router.post('/', throttle('payment'), validate(transferSchema), asyncHandler(createTransferController));
router.get('/:transactionId', validate(getTransferSchema), asyncHandler(getTransferController));
router.get('/', validate(historySchema), asyncHandler(listTransfersController));

export default router;
