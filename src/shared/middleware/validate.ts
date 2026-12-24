/**
 * PayFlow Validation Middleware
 *
 * Zod schema validation for request body, query, params.
 */

import type { Request, Response, NextFunction } from 'express';
import type { AnyZodObject} from 'zod';
import { ZodError } from 'zod';
import { ValidationError } from '../errors/index.js';

/**
 * Validate request against a Zod schema.
 * Schema should have shape: { body?, query?, params? }
 */
export const validate = (schema: AnyZodObject) =>
  async (req: Request, _res: Response, next: NextFunction): Promise<void> => {
    try {
      await schema.parseAsync({
        body: req.body as Record<string, unknown>,
        query: req.query as Record<string, unknown>,
        params: req.params as Record<string, unknown>,
      });
      next();
    } catch (error) {
      if (error instanceof ZodError) {
        const fields: Record<string, string[]> = {};
        for (const issue of error.issues) {
          const path = issue.path.join('.');
          if (!fields[path]) fields[path] = [];
          fields[path].push(issue.message);
        }
        throw new ValidationError('Request validation failed', fields);
      }
      next(error);
    }
  };