import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth/middleware/auth.middleware.js';
import { asyncHandler } from '../../shared/middleware/asyncHandler.js';
import { validate } from '../../shared/middleware/validate.js';
import { historySchema } from '../transfers/validation/transfer.schema.js';
import { getNotification, listNotifications } from './controller.js';

const router = Router();
const detail = z.object({ params: z.object({ eventId: z.string().uuid() }) });
router.use(authenticate);
router.get('/', validate(historySchema), asyncHandler(listNotifications));
router.get('/:eventId', validate(detail), asyncHandler(getNotification));
export default router;
