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

/**
 * JWT token payload interface.
 */
export interface JwtPayload {
  sub: string; // user ID
  email: string;
  type: 'access' | 'refresh';
  iat?: number;
  exp: number;
  version: number;
}

/**
 * Generate a JWT access token (short-lived).
 * @param userId - User UUID
 * @param email - User email
 * @returns Signed JWT string
 */
export function generateAccessToken(userId: string, email: string, version: number): string {
  return jwt.sign(
    { sub: userId, email, version, type: 'access' },
    config.jwt.accessSecret,
    { expiresIn: config.jwt.accessExpiry }
  );
}

/**
 * Generate a JWT refresh token (long-lived).
 * @param userId - User UUID
 * @param email - User email
 * @returns Signed JWT string
 */
export function generateRefreshToken(userId: string, email: string, version: number): string {
  return jwt.sign(
    { sub: userId, email, version, type: 'refresh' },
    config.jwt.refreshSecret,
    { expiresIn: config.jwt.refreshExpiry }
  );
}

/**
 * Verify and decode a JWT token.
 * @param token - JWT string
 * @param type - Expected token type ('access' or 'refresh')
 * @returns Decoded payload if valid
 * @throws Error if token is invalid, expired, or wrong type
 */
export function verifyToken(token: string, type: 'access' | 'refresh'): JwtPayload {
  const secret = type === 'access' ? config.jwt.accessSecret : config.jwt.refreshSecret;

  const decoded = jwt.verify(token, secret, { algorithms: ['HS256'] });
  const payload = z.object({
    sub: z.string().uuid(),
    email: z.string().email(),
    type: z.enum(['access', 'refresh']),
    version: z.number().int().nonnegative().max(2147483647),
    exp: z.number().int(),
    iat: z.number().int().optional(),
  }).parse(decoded);
  if (payload.type !== type) throw new Error('Wrong token type');
  return payload;
}
