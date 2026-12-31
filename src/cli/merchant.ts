import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { deliver } from '../modules/merchant/delivery.js';
import { closePool } from '../shared/database/index.js';
import { logger } from '../shared/logging/index.js';

async function run() {
  const endpoint = new URL(z.url().parse(process.env['MERCHANT_RECEIVER']));
  if (
    endpoint.username ||
    endpoint.password ||
    endpoint.search ||
    endpoint.hash ||
    !(
      endpoint.protocol === 'https:' ||
      (endpoint.protocol === 'http:' &&
        ['localhost', '127.0.0.1', 'receiver'].includes(endpoint.hostname))
    )
  )
    throw Error('Invalid simulator receiver');
  let running = true;
  const stop = () => {
    running = false;
  };
  process.once('SIGTERM', stop);
  process.once('SIGINT', stop);
  while (running) {
    try {
      if (!(await deliver(endpoint))) await sleep(1000);
    } catch {
      logger.error('Merchant delivery unavailable');
      await sleep(3000);
    }
  }
}
void run()
  .catch(() => {
    logger.error('Merchant worker configuration failed');
    process.exitCode = 1;
  })
  .finally(closePool);
