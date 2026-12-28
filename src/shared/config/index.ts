/**
 * PayFlow Configuration
 * Validated with Zod at startup
 */

import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

const expiry = z
  .string()
  .regex(/^[1-9]\d{0,5}[smhd]$/)
  .transform(value => {
    const seconds = { s: 1, m: 60, h: 3600, d: 86400 };
    const unit = value.slice(-1) as keyof typeof seconds;
    return Number(value.slice(0, -1)) * seconds[unit];
  });

const configSchema = z.object({
  nodeEnv: z.enum(['development', 'test', 'production']).default('development'),
  port: z.coerce.number().int().positive().default(3000),
  database: z.object({
    host: z.string().default('localhost'),
    port: z.coerce.number().int().positive().default(5434),
    name: z.string().min(1).default('payflow'),
    user: z.string().min(1).default('payflow'),
    password: z.string().min(1),
  }),
  jwt: z
    .object({
      accessSecret: z.string().trim().min(32, 'JWT access secret must be at least 32 characters'),
      refreshSecret: z.string().trim().min(32, 'JWT refresh secret must be at least 32 characters'),
      accessExpiry: expiry.prefault('15m').refine(n => n <= 900),
      refreshExpiry: expiry.prefault('7d').refine(n => n <= 2592000),
    })
    .refine(jwt => jwt.accessSecret !== jwt.refreshSecret, 'Use distinct signing keys'),
  logging: z.object({
    level: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    pretty: z
      .enum(['true', 'false'])
      .default('false')
      .transform(value => value === 'true'),
  }),
});

export type Config = z.infer<typeof configSchema>;

const rawConfig = {
  nodeEnv: process.env['NODE_ENV'],
  port: process.env['PORT'],
  database: {
    host: process.env['DB_HOST'],
    port: process.env['DB_PORT'],
    name: process.env['DB_NAME'],
    user: process.env['DB_USER'],
    password: process.env['DB_PASSWORD'],
  },
  jwt: {
    accessSecret: process.env['JWT_ACCESS_SECRET'],
    refreshSecret: process.env['JWT_REFRESH_SECRET'],
    accessExpiry: process.env['JWT_ACCESS_EXPIRY'],
    refreshExpiry: process.env['JWT_REFRESH_EXPIRY'],
  },
  logging: {
    level: process.env['LOG_LEVEL'],
    pretty: process.env['LOG_PRETTY'],
  },
};

// Non-HTTP workers and migration commands need no API signing or refresh keys.
const result = configSchema.omit({ jwt: true }).safeParse(rawConfig);
const credentials = configSchema.shape.jwt.safeParse(rawConfig.jwt);

if (!result.success) {
  const errors = result.error.issues.map(i => `${i.path.join('.')}: invalid setting`).join('\n');
  throw new Error(`Config validation failed:\n${errors}`);
}

export const config: Config = {
  ...result.data,
  get jwt() {
    if (!credentials.success) throw new Error('Invalid API signing secrets or token lifetimes');
    return credentials.data;
  },
};
