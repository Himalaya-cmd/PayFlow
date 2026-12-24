/**
 * PayFlow Auth Middleware
 *
 * JWT verification and user attachment to request.
 */

import type { Request, Response, NextFunction } from 'express';
import { verifyToken } from '../../../shared/utils/crypto.js';
import { logger } from '../../../shared/logging/index.js';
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

/**
 * Authentication middleware - verifies access token and attaches user to request.
 */
export const authenticate = (req: Request, _res: Response, next: NextFunction): void => {
  try {
    const token = extractToken(req);
    if (!token) {
      throw new AuthenticationError('Access token required');
    }

    const payload = verifyToken(token, 'access');

    // Attach user info to request
    req.user = {
      id: payload.sub,
      email: payload.email,
    };

    next();
  } catch (error) {
    logger.debug({ error: (error as Error).message }, 'Authentication failed');
    next(error);
  }
};

/**
 * Optional authentication - attaches user if token present, continues if not.
 */
export const optionalAuth = (req: Request, _res: Response, next: NextFunction): void => {
  try {
    const token = extractToken(req);
    if (token) {
      const payload = verifyToken(token, 'access');
      req.user = {
        id: payload.sub,
        email: payload.email,
      };
    }
    next();
  } catch {
    // Ignore invalid tokens for optional auth
    next();
  }
};