import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth/middleware/auth.middleware.js';
import { asyncHandler } from '../../shared/middleware/asyncHandler.js';
import { validate } from '../../shared/middleware/validate.js';
import { throttle } from '../../shared/middleware/security.js';
import { BusinessRuleError } from '../../shared/errors/index.js';
import { onboard, checkout, confirm, createOrder, dashboard } from './service.js';

const uuid = z.uuid().toLowerCase();
const params = z.object({ id: uuid });
const shop = z.strictObject({
  name: z
    .string()
    .trim()
    .min(1)
    .max(80)
    .regex(/^[\p{L}\p{N} .&'-]+$/u),
});
const order = z.strictObject({
  reference: z.string().regex(/^[A-Za-z0-9_.-]{1,64}$/),
  amountPaise: z.int().positive().max(1000000),
  expiresIn: z.int().min(1).max(86400),
});
const payment = z.strictObject({ idempotencyKey: uuid });
export const gateway = Router();
gateway.use(authenticate);
gateway.post(
  '/merchant',
  throttle('payment'),
  validate(z.object({ body: shop })),
  asyncHandler(async (req, res) => {
    res.status(201).json(await onboard(req.user!.id, (req.body as z.infer<typeof shop>).name));
  })
);
gateway.get(
  '/merchant',
  validate(
    z.object({
      query: z.strictObject({ offset: z.coerce.number().int().min(0).max(100000).default(0) }),
    })
  ),
  asyncHandler(async (req, res) => {
    res.json(await dashboard(req.user!.id, Number(req.query['offset'])));
  })
);
gateway.post(
  '/orders',
  throttle('payment'),
  validate(z.object({ body: order })),
  asyncHandler(async (req, res) => {
    res.status(201).json(await createOrder(req.user!.id, req.body as z.infer<typeof order>));
  })
);
gateway.get(
  '/checkout/:id',
  validate(z.object({ params })),
  asyncHandler(async (req, res) => {
    res.json(await checkout(req.params['id']!, req.user!.id));
  })
);
gateway.post(
  '/checkout/:id',
  throttle('payment'),
  validate(z.object({ params, body: payment })),
  asyncHandler(async (req, res) => {
    const transactionId = await confirm(
      req.user!.id,
      req.params['id']!,
      (req.body as z.infer<typeof payment>).idempotencyKey
    );
    if (!transactionId)
      throw new BusinessRuleError('Payment declined. Check your balance and safety limits.');
    res.status(201).json({ transactionId, status: 'paid' });
  })
);
