/**
 * PayFlow - Entry Point
 */

import { createApp, startServer } from './app.js';
import { logger } from './shared/logging/index.js';

async function main(): Promise<void> {
  try {
    const app = createApp();
    await startServer(app);

    const shutdown = (signal: string): void => {
      logger.info({ signal }, 'Shutting down');
      process.exit(0);
    };

    process.on('SIGTERM', () => void shutdown('SIGTERM'));
    process.on('SIGINT', () => void shutdown('SIGINT'));
  } catch (err) {
    logger.fatal({ err }, 'Failed to start');
    process.exit(1);
  }
}

void main();