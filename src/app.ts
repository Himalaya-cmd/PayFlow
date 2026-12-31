import { operator, access } from './modules/operator/routes.js';
import { authenticate } from './modules/auth/middleware/auth.middleware.js';
import { disconnectRedis } from './shared/redis.js';
import { z } from 'zod';
import { gateway } from './modules/merchant/routes.js';
import { operations, webhook } from './modules/operations/routes.js';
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

import { observe, monitor } from './shared/metrics.js';
import { healthCheck, closePool } from './shared/database/index.js';

export function createApp(): Application {
  // Validate HTTP-only secrets before accepting traffic.
  void config.jwt;
  const app = express();

  app.disable('x-powered-by');
  const proxy = z.ipv4().optional().parse(process.env['TRUSTED_PROXY_IP']);
  if (proxy)
    app.set(
      'trust proxy',
      (ip: string, hop: number) => hop === 0 && (ip === proxy || ip === '::ffff:' + proxy)
    );
  app.use(observe);
  app.use(browserPolicy);
  app.get('/ready', (_req, res) => {
    void healthCheck().then(ok => res.sendStatus(ok ? 200 : 503));
  });
  app.post(
    '/api/v1/provider/events',
    express.raw({ type: 'application/json', inflate: false, limit: '16kb' }),
    webhook
  );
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

  app.use('/api/v1/operations', operations);
  app.use('/api/v1/gateway', gateway);
  app.get('/api/v1/access', authenticate, access);
  app.use('/api/v1/operator', operator);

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
      const exporter = monitor('api');
      const drain = () => {
        if (!server.listening) return;
        const deadline = setTimeout(() => process.exit(1), 30000);
        deadline.unref();
        exporter?.close();
        disconnectRedis();
        server.close(() => {
          void closePool().catch(() => {
            process.exitCode = 1;
          });
        });
      };
      process.once('SIGTERM', drain);
      process.once('SIGINT', drain);
      logger.info({ port: config.port, env: config.nodeEnv }, 'Server started');
      resolve();
    });
    server.on('error', () => {
      logger.error('Server error');
      process.exit(1);
    });
  });
}
