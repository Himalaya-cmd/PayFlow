import { Router } from 'express';
import { labReport } from './lab.js';
import { z } from 'zod';
import { query, withTransaction } from '../../shared/database/index.js';
import { AuthorizationError, ConflictError } from '../../shared/errors/index.js';
import { asyncHandler } from '../../shared/middleware/asyncHandler.js';
import { throttle } from '../../shared/middleware/security.js';
import { validate } from '../../shared/middleware/validate.js';
import { authenticate } from '../auth/middleware/auth.middleware.js';
import { queueHealth } from '../../shared/redis.js';
import type { PoolClient } from 'pg';

const privileges = `SELECT EXISTS(SELECT FROM merchants WHERE owner_id=$1) AS merchant,
 EXISTS(SELECT FROM operators WHERE user_id=$1) AS operator,
 EXISTS(SELECT FROM operators WHERE user_id=$1 AND can_replay) AS "canReplay"`;
export const access = asyncHandler(async (req, res) => {
  res.json((await query(privileges, [req.user!.id])).rows[0]);
});

async function review<T>(user: string, work: (c: PoolClient, replay: boolean) => Promise<T>) {
  return withTransaction(async c => {
    if (!(await c.query('SELECT FROM operators WHERE user_id=$1', [user])).rowCount)
      throw new AuthorizationError();
    // Never run investigations under the API's payment grants.
    const role = z
      .string()
      .regex(/^payflow_review(?:_[a-f0-9]{32})?$/)
      .parse(process.env['REVIEW_ROLE'] ?? 'payflow_review');
    await c.query('SET LOCAL ROLE ' + role);
    const grant = (
      await c.query<{ can_replay: boolean }>('SELECT can_replay FROM operators WHERE user_id=$1', [
        user,
      ])
    ).rows[0];
    if (!grant) throw new AuthorizationError();
    return work(c, grant.can_replay);
  });
}
const filters = z.object({ query: z.strictObject({ id: z.uuid().optional() }) });
const replay = z.strictObject({
  target: z.uuid(),
  action: z.enum(['notification_retry', 'merchant_retry']),
});
export const operator = Router();
operator.use(authenticate);
operator.get(
  '/',
  validate(filters),
  asyncHandler(async (req, res) => {
    const report = await review(req.user!.id, async (c, canReplay) => {
      const health = await queueHealth(
        async () => (await c.query<Record<string, unknown>>('SELECT * FROM review_health')).rows[0]!
      );
      const payments = await c.query(
        'SELECT * FROM review_payments WHERE ($1::uuid IS NULL OR transaction_id=$1) ORDER BY created_at DESC LIMIT 50',
        [req.query['id']]
      );
      const runs = await c.query(
        'SELECT * FROM reconciliation_runs ORDER BY checked_at DESC LIMIT 10'
      );
      const dead = await c.query('SELECT * FROM review_dead ORDER BY failed_at DESC LIMIT 50');
      const audit = await c.query(
        'SELECT * FROM operator_audit ORDER BY occurred_at DESC LIMIT 25'
      );
      return {
        canReplay,
        health,
        payments: payments.rows,
        runs: runs.rows,
        dead: dead.rows,
        audit: audit.rows,
      };
    });
    res.json({ ...report, lab: await labReport() });
  })
);
operator.post(
  '/replay',
  throttle('payment'),
  validate(z.object({ body: replay })),
  asyncHandler(async (req, res) => {
    const { target, action } = req.body as z.infer<typeof replay>;
    await review(req.user!.id, async (c, allowed) => {
      if (!allowed) throw new AuthorizationError();
      if (
        !(
          await c.query<{ done: boolean }>('SELECT replay_dead($1,$2,$3) done', [
            req.user!.id,
            target,
            action,
          ])
        ).rows[0]?.done
      )
        throw new ConflictError('Already processed or ineligible');
    });
    res.sendStatus(204);
  })
);
