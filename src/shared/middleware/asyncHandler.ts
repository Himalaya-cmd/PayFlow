/**
 * PayFlow Async Handler Middleware
 *
 * Wrapper to catch errors in async route handlers and pass to error middleware.
 */

import type { Request, Response, NextFunction } from 'express';

/**
 * Wrap async route handler to catch errors.
 * Accepts a handler that returns Promise<void> or void and returns a standard Express RequestHandler.
 */
export function asyncHandler(
  handler: (req: Request, res: Response, next: NextFunction) => Promise<void> | void
): (req: Request, res: Response, next: NextFunction) => void {
  return (req: Request, res: Response, next: NextFunction): void => {
    Promise.resolve(handler(req, res, next)).catch(next);
  };
}