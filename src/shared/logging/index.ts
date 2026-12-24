/**
 * PayFlow Logging - Pino structured logger
 */

import pino, { type Logger } from 'pino';
import { config } from '../config/index.js';

const logger: Logger = config.logging.pretty
  ? pino({
      level: config.logging.level,
      transport: {
        target: 'pino-pretty',
        options: { colorize: true, translateTime: 'HH:MM:ss Z', ignore: 'pid,hostname' },
      },
    })
  : pino({ level: config.logging.level });

export { logger };