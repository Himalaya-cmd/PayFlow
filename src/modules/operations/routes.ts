import { Router } from 'express';
import { z } from 'zod';
import { authenticate } from '../auth/middleware/auth.middleware.js';
import { throttle } from '../../shared/middleware/security.js';
import { validate } from '../../shared/middleware/validate.js';
import { asyncHandler } from '../../shared/middleware/asyncHandler.js';
import { compensate, funding, receive, returnsFor, topUp } from './service.js';
import { verify } from './provider.js';

export const webhook = asyncHandler(async (req, res) => {
  res.json(
    await receive(
      verify({
        body: req.body as Buffer,
        timestamp: req.get('PayFlow-Timestamp') ?? '',
        signature: req.get('PayFlow-Signature') ?? '',
      })
    )
  );
});
const key = z.uuid().toLowerCase();
const params = z.object({ id: key });
const top = z.strictObject({
  idempotencyKey: key,
  amountPaise: z.int().positive().max(1000000),
  scenario: z.enum(['success', 'failure', 'timeout', 'duplicate']),
});
const adjustment = z.discriminatedUnion('kind', [
  z.strictObject({
    idempotencyKey: key,
    kind: z.literal('refund'),
    amountPaise: z.int().positive(),
  }),
  z.strictObject({ idempotencyKey: key, kind: z.literal('reversal') }),
]);
export const operations = Router();
operations.use(authenticate);
operations.post(
  '/topups',
  throttle('payment'),
  validate(z.object({ body: top })),
  asyncHandler(async (req, res) => {
    res.status(201).json(await topUp(req.user!.id, req.body as z.infer<typeof top>));
  })
);
operations.get(
  '/topups',
  asyncHandler(async (req, res) => {
    res.json(await funding(req.user!.id));
  })
);
operations.get(
  '/topups/:id',
  validate(z.object({ params })),
  asyncHandler(async (req, res) => {
    res.json((await funding(req.user!.id, req.params['id']))[0]);
  })
);
operations.get(
  '/payments/:id/returns',
  validate(z.object({ params })),
  asyncHandler(async (req, res) => {
    res.json(await returnsFor(req.user!.id, req.params['id']!));
  })
);
operations.post(
  '/payments/:id/returns',
  throttle('payment'),
  validate(z.object({ params, body: adjustment })),
  asyncHandler(async (req, res) => {
    const result = await compensate(
      req.user!.id,
      req.params['id']!,
      req.body as z.infer<typeof adjustment>
    );
    res.status(result.rejection ? 422 : 201).json(result);
  })
);
