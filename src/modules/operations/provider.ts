import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';
import { z } from 'zod';
import { config } from '../../shared/config/index.js';
import { AuthenticationError, ValidationError } from '../../shared/errors/index.js';

const schema = z.strictObject({
  eventId: z.uuid(),
  intentId: z.uuid(),
  amountPaise: z.int().positive(),
  outcome: z.enum(['success', 'failure']),
});
export type Event = z.infer<typeof schema>;
export type Scenario = 'success' | 'failure' | 'timeout' | 'duplicate';
interface Delivery {
  body: Buffer;
  timestamp: string;
  signature: string;
}
export interface PaymentProvider {
  submit(intentId: string, amountPaise: number, scenario: Scenario): Delivery[];
}

// Domain-separated simulator key. No shared external provider credentials.
function mac(body: Buffer, timestamp: string) {
  const key = createHmac('sha256', config.jwt.refreshSecret)
    .update('payflow:simulator:v1')
    .digest();
  return createHmac('sha256', key)
    .update(timestamp + '.')
    .update(body)
    .digest();
}
export function sign(event: Event, timestamp = String(Math.floor(Date.now() / 1000))): Delivery {
  const body = Buffer.from(JSON.stringify(event));
  return { body, timestamp, signature: mac(body, timestamp).toString('hex') };
}
export function verify({ body, timestamp, signature }: Delivery) {
  if (
    !Buffer.isBuffer(body) ||
    !/^\d{10}$/.test(timestamp) ||
    Math.abs(Date.now() / 1000 - Number(timestamp)) > 300 ||
    !/^[a-f0-9]{64}$/.test(signature) ||
    !timingSafeEqual(mac(body, timestamp), Buffer.from(signature, 'hex'))
  )
    throw new AuthenticationError('Invalid provider signature or timestamp');
  try {
    return schema.parse(JSON.parse(body.toString('utf8')));
  } catch {
    throw new ValidationError('Invalid provider event');
  }
}
export const simulator: PaymentProvider = {
  submit(intentId, amountPaise, scenario) {
    if (scenario === 'timeout') return [];
    const event = sign({
      intentId,
      amountPaise,
      eventId: randomUUID(),
      outcome: scenario === 'failure' ? 'failure' : 'success',
    });
    return scenario === 'duplicate' ? [event, event] : [event];
  },
};
