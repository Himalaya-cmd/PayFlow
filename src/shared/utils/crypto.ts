/**
 * PayFlow Cryptographic Utilities
 *
 * Password hashing with bcrypt and JWT token handling.
 */

import bcrypt from 'bcryptjs';
import jwt from 'jsonwebtoken';
import { config } from '../config/index.js';
import { logger } from '../logging/index.js';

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
  exp?: number;
}

/**
 * Generate a JWT access token (short-lived).
 * @param userId - User UUID
 * @param email - User email
 * @returns Signed JWT string
 */
export function generateAccessToken(userId: string, email: string): string {
  return jwt.sign(
    { sub: userId, email, type: 'access' },
    config.jwt.accessSecret,
    { expiresIn: config.jwt.accessExpiry as `${number}${'ms' | 's' | 'm' | 'h' | 'd' | 'w' | 'y'}` }
  );
}

/**
 * Generate a JWT refresh token (long-lived).
 * @param userId - User UUID
 * @param email - User email
 * @returns Signed JWT string
 */
export function generateRefreshToken(userId: string, email: string): string {
  return jwt.sign(
    { sub: userId, email, type: 'refresh' },
    config.jwt.refreshSecret,
    { expiresIn: config.jwt.refreshExpiry as `${number}${'ms' | 's' | 'm' | 'h' | 'd' | 'w' | 'y'}` }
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

  try {
    const decoded = jwt.verify(token, secret) as JwtPayload;

    if (decoded.type !== type) {
      throw new Error(`Invalid token type: expected ${type}, got ${decoded.type}`);
    }

    return decoded;
  } catch (error) {
    logger.debug({ error: (error as Error).message, type }, 'Token verification failed');
    throw error;
  }
}

/**
 * Decode a JWT without verification (for debugging/logging).
 * @param token - JWT string
 * @returns Decoded payload or null if malformed
 */
export function decodeToken(token: string): JwtPayload | null {
  try {
    return jwt.decode(token) as JwtPayload | null;
  } catch {
    return null;
  }
}