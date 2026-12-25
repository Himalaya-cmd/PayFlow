import 'dotenv/config';
import { z } from 'zod';
const env = process.env;
const limit = (key: string, fallback: number) =>
  z.coerce.number().int().min(1).max(1000000).default(fallback).parse(env[key]);
const paise = (key: string, fallback: number) =>
  z
    .string()
    .regex(/^[1-9]\d{0,15}$/)
    .transform(Number)
    .pipe(z.number().int().positive().safe())
    .parse(env[key] ?? String(fallback));
const production = env['NODE_ENV'] === 'production';
const origin = env['BROWSER_ORIGIN'] ?? (production ? '' : 'http://localhost:5173');
if (
  !z.string().url().safeParse(origin).success ||
  new URL(origin).origin !== origin ||
  !(origin.startsWith('https://') || (!production && origin.startsWith('http://')))
) {
  throw new Error(
    'Set an exact BROWSER_ORIGIN without a trailing slash. Production requires HTTPS'
  );
}
export const security = {
  origin,
  limits: {
    register: limit('REGISTER_LIMIT', 15),
    login: limit('LOGIN_LIMIT', 20),
    refresh: limit('REFRESH_LIMIT', 60),
    payment: limit('PAYMENT_LIMIT', 120),
  },
  fraud: {
    windowSeconds: limit('FRAUD_WINDOW_SECONDS', 60),
    largePaise: paise('FRAUD_LARGE_PAISE', 1000000),
    maxPayments: limit('FRAUD_MAX_PAYMENTS', 20),
    maxFailures: limit('FRAUD_MAX_FAILURES', 8),
    velocityPaise: paise('FRAUD_VELOCITY_PAISE', 3000000),
  },
};
