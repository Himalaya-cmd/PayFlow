import { browserPolicy } from './shared/middleware/security.js';
/**
 * PayFlow Express Application
 */

import express, { type Application, type Request, type Response } from 'express';
import cookieParser from 'cookie-parser';
import { config } from './shared/config/index.js';
import { logger } from './shared/logging/index.js';
import { AppError } from './shared/errors/index.js';
import authRoutes from './modules/auth/routes/auth.routes.js';
import walletRoutes from './modules/wallets/routes/wallet.routes.js';
import transferRoutes from './modules/transfers/routes/transfer.routes.js';
import notificationRoutes from './modules/notifications/routes.js';

export function createApp(): Application {
  // Validate HTTP-only secrets before accepting traffic.
  void config.jwt;
  const app = express();

  app.disable('x-powered-by');
  app.use(browserPolicy);
  app.use(express.json({ limit: '16kb', inflate: false }));
  app.use(cookieParser());

  // Health check endpoint
  app.get('/health', (_req: Request, res: Response) => {
    res.json({
      status: 'healthy',
      timestamp: new Date().toISOString(),
      service: 'payflow',
      version: process.env['npm_package_version'] ?? '1.0.0',
    });
  });

  // API routes
  app.use('/api/v1/auth', authRoutes);
  app.use('/api/v1/wallet', walletRoutes);
  app.use('/api/v1/transfers', transferRoutes);
  app.use('/api/v1/notifications', notificationRoutes);

  // 404 handler
  app.use((_req: Request, res: Response) => {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
  });

  // Error handler
  app.use((err: Error, _req: Request, res: Response, _next: express.NextFunction) => {
    if (err instanceof SyntaxError && 'type' in err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Invalid JSON' } });
    }
    if ('type' in err && err.type === 'entity.too.large') {
      return res
        .status(413)
        .json({ error: { code: 'PAYLOAD_TOO_LARGE', message: 'Request too large' } });
    }
    if ('status' in err && err.status === 415)
      return res
        .status(415)
        .json({ error: { code: 'UNSUPPORTED_MEDIA', message: 'Unsupported encoding' } });
    if (err instanceof AppError) {
      logger.warn({ code: err.code, statusCode: err.statusCode }, 'Application error');
      return res
        .status(err.statusCode)
        .json({ error: { code: err.code, message: err.message, ...err.metadata } });
    }
    logger.error('Unhandled error');
    res.status(500).json({ error: { code: 'INTERNAL_ERROR', message: 'Internal server error' } });
  });

  return app;
}

export async function startServer(app: Application): Promise<void> {
  return new Promise(resolve => {
    const server = app.listen(config.port, () => {
      logger.info({ port: config.port, env: config.nodeEnv }, 'Server started');
      resolve();
    });
    server.on('error', () => {
      logger.error('Server error');
      process.exit(1);
    });
  });
}
