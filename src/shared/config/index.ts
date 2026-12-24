/**
 * PayFlow Configuration
 * Validated with Zod at startup
 */

import { z } from 'zod';
import dotenv from 'dotenv';

dotenv.config();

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
  jwt: z.object({
    accessSecret: z.string().min(32, 'JWT access secret must be at least 32 characters'),
    refreshSecret: z.string().min(32, 'JWT refresh secret must be at least 32 characters'),
    accessExpiry: z.string().default('15m'),
    refreshExpiry: z.string().default('7d'),
  }),
  logging: z.object({
    level: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace']).default('info'),
    pretty: z.enum(['true', 'false']).default('false').transform(value => value === 'true'),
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

const result = configSchema.safeParse(rawConfig);

if (!result.success) {
  const errors = result.error.issues.map(i => `${i.path.join('.')}: ${i.message}`).join('\n');
  throw new Error(`Config validation failed:\n${errors}`);
}

export const config = result.data;