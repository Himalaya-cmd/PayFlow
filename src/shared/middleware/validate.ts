/**
 * PayFlow Validation Middleware
 *
 * Zod schema validation for request body, query, params.
 */

import type { RequestHandler } from 'express';
import type { AnyZodObject } from 'zod';
import { ValidationError } from '../errors/index.js';

// All current schemas are synchronous. Express 4 forwards errors via next.
export const validate =
  (schema: AnyZodObject): RequestHandler =>
  (req, _res, next) => {
    const result = schema.safeParse({
      body: req.body as unknown,
      query: req.query,
      params: req.params,
    });
    if (!result.success) {
      const fields: Record<string, string[]> = {};
      for (const issue of result.error.issues) {
        const path = issue.path.join('.');
        (fields[path] ??= []).push('Invalid value');
      }
      next(new ValidationError('Request validation failed', fields));
      return;
    }
    if ('body' in result.data) req.body = result.data['body'] as unknown;
    if ('params' in result.data) req.params = result.data['params'] as typeof req.params;
    if ('query' in result.data) req.query = result.data['query'] as typeof req.query;
    next();
  };
