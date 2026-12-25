/**
 * PayFlow Express Type Extensions
 *
 * Extends Express Request with authenticated user.
 */

import 'express';

declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        sessionId: string;
      };
    }
  }
}
