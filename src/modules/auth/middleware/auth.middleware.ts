/**
 * PayFlow Auth Middleware
 *
 * JWT verification and user attachment to request.
 */

import type { Request } from 'express';
import { asyncHandler } from '../../../shared/middleware/asyncHandler.js';
import { hasCurrentVersion } from '../repositories/user.repository.js';
import { verifyToken } from '../../../shared/utils/crypto.js';
import { AuthenticationError } from '../../../shared/errors/index.js';

/**
 * Extract token from Authorization header or cookie.
 */
function extractToken(req: Request): string | null {
  // Check Authorization header first
  const authHeader = req.headers.authorization;
  if (authHeader?.startsWith('Bearer ')) {
    return authHeader.slice(7);
  }

  // Fall back to cookie
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  return cookies?.['accessToken'] ?? null;
}

async function identify(req: Request): Promise<void> {
  const token = extractToken(req);
  if (!token) return;
  let payload;
  try {
    payload = verifyToken(token, 'access');
  } catch {
    return;
  }
  if (await hasCurrentVersion(payload.sub, payload.version)) {
    req.user = { id: payload.sub, email: payload.email };
  }
}

export const authenticate = asyncHandler(async (req, _res, next) => {
  await identify(req);
  if (!req.user) throw new AuthenticationError('Invalid or expired access token');
  next();
});

export const optionalAuth = asyncHandler(async (req, _res, next) => {
  await identify(req);
  next();
});
