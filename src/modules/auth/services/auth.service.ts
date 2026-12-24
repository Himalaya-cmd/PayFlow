/**
 * PayFlow Auth Service
 *
 * Business logic for authentication: register, login, refresh, logout.
 */

import {
  createUser,
  findUserByEmail,
  findUserById,
  emailExists,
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
  // Check if email already exists
  const exists = await emailExists(email);
  if (exists) {
    throw new ConflictError('Email already registered');
  }

  const passwordHash = await hashPassword(password);

  // Use transaction to ensure user + wallet created atomically
  const user = await withTransaction(async (client) => {
    const newUser = await createUser(client, {
      email,
      passwordHash,
      fullName,
    });

    // Create wallet for the user
    await createWallet(client, { userId: newUser.id });

    return newUser;
  });

  const tokens = generateTokens(user.id, user.email);

  logger.info({ userId: user.id, email }, 'User registered');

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

  const tokens = generateTokens(user.id, user.email);

  logger.info({ userId: user.id, email }, 'User logged in');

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
  if (!user) {
    throw new AuthenticationError('User not found');
  }

  const tokens = generateTokens(user.id, user.email);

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
function generateTokens(userId: string, email: string): AuthTokens {
  return {
    accessToken: generateAccessToken(userId, email),
    refreshToken: generateRefreshToken(userId, email),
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
  await withTransaction(async (client) => {
    const { queryWithClient } = await import('../../../shared/database/index.js');
    await queryWithClient(client, `UPDATE users SET password_hash = $1 WHERE id = $2`, [newPasswordHash, userId]);
  });

  logger.info({ userId }, 'Password changed');
}