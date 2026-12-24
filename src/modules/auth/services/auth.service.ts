/**
 * PayFlow Auth Service
 *
 * Business logic for authentication: register, login, refresh, logout.
 */

import {
  createUser,
  findUserByEmail,
  findUserById,
  updatePasswordHash,
} from '../repositories/user.repository.js';
import { createWallet } from '../../wallets/repositories/wallet.repository.js';
import { withTransaction } from '../../../shared/database/index.js';
import { hashPassword, verifyPassword, generateAccessToken, generateRefreshToken, verifyToken } from '../../../shared/utils/crypto.js';
import { logger } from '../../../shared/logging/index.js';
import { ConflictError, AuthenticationError, NotFoundError } from '../../../shared/errors/index.js';

export interface AuthTokens {
  accessToken: string;
  refreshToken: string;
}

export interface RegisterResult {
  user: {
    id: string;
    email: string;
    fullName: string;
  };
  tokens: AuthTokens;
}

export interface LoginResult {
  user: {
    id: string;
    email: string;
    fullName: string;
  };
  tokens: AuthTokens;
}

/**
 * Register a new user.
 * Creates user, wallet, and returns auth tokens.
 */
export async function register(
  email: string,
  password: string,
  fullName: string
): Promise<RegisterResult> {
  const passwordHash = await hashPassword(password);
  const user = await withTransaction(async client => {
    const newUser = await createUser(client, { email, passwordHash, fullName });
    await createWallet(client, { userId: newUser.id });
    return newUser;
  }).catch((error: unknown) => {
    if (
      error instanceof Error &&
      'code' in error && error.code === '23505' &&
      'constraint' in error &&
      (error.constraint === 'users_email_key' || error.constraint === 'users_lower_email_key')
    ) {
      throw new ConflictError('Email already registered');
    }
    throw error;
  });

  const tokens = generateTokens(user.id, user.email, user.token_version);

  logger.info({ userId: user.id }, 'User registered');

  return {
    user: {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
    },
    tokens,
  };
}

/**
 * Login with email and password.
 */
export async function login(email: string, password: string): Promise<LoginResult> {
  const user = await findUserByEmail(email);
  if (!user) {
    throw new AuthenticationError('Invalid credentials');
  }

  const valid = await verifyPassword(password, user.password_hash);
  if (!valid) {
    throw new AuthenticationError('Invalid credentials');
  }

  const tokens = generateTokens(user.id, user.email, user.token_version);

  logger.info({ userId: user.id }, 'User logged in');

  return {
    user: {
      id: user.id,
      email: user.email,
      fullName: user.full_name,
    },
    tokens,
  };
}

/**
 * Refresh access token using refresh token.
 */
export async function refresh(refreshToken: string): Promise<AuthTokens> {
  let payload;
  try {
    payload = verifyToken(refreshToken, 'refresh');
  } catch {
    throw new AuthenticationError('Invalid or expired refresh token');
  }

  // Verify user still exists
  const user = await findUserById(payload.sub);
  if (!user || user.token_version !== payload.version) {
    throw new AuthenticationError('Invalid or expired refresh token');
  }

  const tokens = generateTokens(user.id, user.email, user.token_version);

  logger.debug({ userId: user.id }, 'Token refreshed');

  return tokens;
}

/**
 * Logout (placeholder for token blacklisting if needed).
 */
export function logout(refreshToken?: string): void {
  if (refreshToken) {
    try {
      const payload = verifyToken(refreshToken, 'refresh');
      logger.debug({ userId: payload.sub }, 'User logged out');
    } catch {
      // Ignore invalid tokens on logout
    }
  }
}

/**
 * Generate access and refresh tokens.
 */
function generateTokens(userId: string, email: string, version: number): AuthTokens {
  return {
    accessToken: generateAccessToken(userId, email, version),
    refreshToken: generateRefreshToken(userId, email, version),
  };
}

/**
 * Get user profile by ID.
 */
export async function getProfile(userId: string): Promise<{ id: string; email: string; fullName: string } | null> {
  const user = await findUserById(userId);
  if (!user) return null;

  return {
    id: user.id,
    email: user.email,
    fullName: user.full_name,
  };
}

/**
 * Change password.
 */
export async function changePassword(userId: string, currentPassword: string, newPassword: string): Promise<void> {
  const user = await findUserById(userId);
  if (!user) {
    throw new NotFoundError('User');
  }

  const valid = await verifyPassword(currentPassword, user.password_hash);
  if (!valid) {
    throw new AuthenticationError('Current password is incorrect');
  }

  const newPasswordHash = await hashPassword(newPassword);
  const changed = await updatePasswordHash(userId, user.password_hash, newPasswordHash);
  if (!changed) throw new AuthenticationError('Credentials have changed. Sign in again');

  logger.info({ userId }, 'Password changed');
}
