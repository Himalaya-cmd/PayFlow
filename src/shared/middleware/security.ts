import { createHmac } from 'node:crypto';
import { tokenWait } from '../redis.js';
import type { RequestHandler } from 'express';
import { config } from '../config/index.js';
import { security } from '../config/security.js';
import { query } from '../database/index.js';
import { AuthorizationError, RateLimitError } from '../errors/index.js';
import { asyncHandler } from './asyncHandler.js';

const methods = ['GET', 'POST', 'DELETE'];
const headers = ['authorization', 'content-type', 'x-payflow-csrf'];

export const browserPolicy: RequestHandler = (req, res, next) => {
  res.set({
    'Cache-Control': 'no-store',
    'Content-Security-Policy': "default-src 'none'; frame-ancestors 'none'; base-uri 'none'",
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
  });
  if (config.nodeEnv === 'production') res.set('Strict-Transport-Security', 'max-age=31536000');
  res.vary('Origin');
  const origin = req.get('Origin');
  const denied = new AuthorizationError('Request origin or CSRF check failed');
  if (origin !== undefined) {
    if (origin !== security.origin) return next(denied);
    res.set({
      'Access-Control-Allow-Origin': origin,
      'Access-Control-Allow-Credentials': 'true',
      'Access-Control-Expose-Headers': 'Retry-After',
    });
  }
  if (req.method === 'OPTIONS') {
    const requested =
      req
        .get('Access-Control-Request-Headers')
        ?.toLowerCase()
        .split(',')
        .map(v => v.trim()) ?? [];
    if (
      !origin ||
      !methods.includes(req.get('Access-Control-Request-Method') ?? '') ||
      requested.some(v => !headers.includes(v))
    )
      return next(denied);
    res
      .set({
        'Access-Control-Allow-Headers': headers.join(', '),
        'Access-Control-Allow-Methods': methods.join(', '),
      })
      .sendStatus(204);
    return;
  }
  if (
    ['POST', 'DELETE'].includes(req.method) &&
    (origin !== undefined || req.get('Sec-Fetch-Site') !== undefined) &&
    (!origin || req.get('X-PayFlow-CSRF') !== '1')
  )
    return next(denied);
  next();
};

// Cookie-authenticated operations always require both signals, even without Fetch Metadata.
export const cookieGuard: RequestHandler = (req, _res, next) => {
  if (req.get('Origin') !== security.origin || req.get('X-PayFlow-CSRF') !== '1')
    return next(new AuthorizationError('Invalid cookie request'));
  next();
};

export function throttle(scope: keyof typeof security.limits) {
  return asyncHandler(async (req, res, next) => {
    const subject = req.user?.id ?? req.ip ?? 'unknown';
    const key = createHmac('sha256', config.jwt.refreshSecret)
      .update('limit:' + subject)
      .digest();
    const wait = await tokenWait(scope + ':' + key.toString('hex'), security.limits[scope]);
    if (wait !== undefined && wait > 0) {
      res.set('Retry-After', String(wait));
      throw new RateLimitError('Too many requests', wait);
    }
    if (wait === 0 && scope === 'payment') {
      next();
      return;
    }
    const row = (
      await query<{ hits: number; wait: number }>(
        `INSERT INTO request_limits(scope,subject,resets_at,hits)
      VALUES($1,$2,clock_timestamp()+interval '60 seconds',1)
      ON CONFLICT(scope,subject) DO UPDATE SET
        hits=CASE WHEN request_limits.resets_at<=statement_timestamp() THEN 1 ELSE least(request_limits.hits+1,1000001) END,
        resets_at=CASE WHEN request_limits.resets_at<=statement_timestamp() THEN EXCLUDED.resets_at ELSE request_limits.resets_at END
      RETURNING hits,greatest(1,ceil(extract(epoch FROM resets_at-clock_timestamp())))::int AS wait`,
        [scope, key]
      )
    ).rows[0]!;
    if (row.hits > security.limits[scope]) {
      res.set('Retry-After', String(row.wait));
      throw new RateLimitError('Too many requests', row.wait);
    }
    next();
  });
}
