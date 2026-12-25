/**
 * PayFlow Cryptographic Utilities
 *
 * Password hashing with bcrypt and JWT token handling.
 */

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { z } from 'zod';

/**
 * Bcrypt cost factor.
 * 12 provides good security vs performance balance (~250ms per hash).
 */
const BCRYPT_COST = 12;

/**
 * Hash a plaintext password.
 * @param password - Plaintext password
 * @returns Bcrypt hash string
 */
export async function hashPassword(password: string): Promise<string> {
  return bcrypt.hash(password, BCRYPT_COST);
}

/**
 * Verify a password against a bcrypt hash.
 * @param password - Plaintext password
 * @param hash - Stored bcrypt hash
 * @returns True if password matches
 */
export async function verifyPassword(password: string, hash: string): Promise<boolean> {
  return bcrypt.compare(password, hash);
}

const claims = z.object({
  sub: z.string().uuid(),
  sid: z.string().uuid(),
  email: z.string().email(),
  version: z.number().int().nonnegative().max(2147483647),
  type: z.literal('access'),
  exp: z.number().int(),
});
export type JwtPayload = z.infer<typeof claims>;
export function generateAccessToken(userId: string, email: string, version: number, sid: string) {
  return jwt.sign({ sub: userId, email, version, sid, type: 'access' }, config.jwt.accessSecret, {
    expiresIn: config.jwt.accessExpiry,
  });
}
export function verifyToken(token: string) {
  return claims.parse(jwt.verify(token, config.jwt.accessSecret, { algorithms: ['HS256'] }));
}
