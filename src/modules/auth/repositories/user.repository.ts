/**
 * PayFlow User Repository
 *
 * Database operations for users table.
 */

import type { PoolClient, QueryResultRow } from 'pg';
import { query, queryWithClient } from '../../../shared/database/index.js';
import { logger } from '../../../shared/logging/index.js';

export interface UserRecord {
  id: string;
  email: string;
  password_hash: string;
  full_name: string;
  created_at: Date;
  updated_at: Date;
}

export interface CreateUserInput {
  email: string;
  passwordHash: string;
  fullName: string;
}

/**
 * Create a new user.
 */
export async function createUser(
  client: PoolClient | null,
  input: CreateUserInput
): Promise<UserRecord> {
  const queryFn = client
    ? <T extends QueryResultRow>(text: string, params?: unknown[]) => queryWithClient<T>(client, text, params)
    : <T extends QueryResultRow>(text: string, params?: unknown[]) => query<T>(text, params);

  const result = await queryFn<UserRecord>(
    `INSERT INTO users (email, password_hash, full_name)
     VALUES ($1, $2, $3)
     RETURNING id, email, password_hash, full_name, created_at, updated_at`,
    [input.email, input.passwordHash, input.fullName]
  );

  const user = result.rows[0] as unknown as UserRecord;
  if (!user) throw new Error('User creation failed');
  logger.debug({ userId: user.id }, 'User created');
  return user;
}

/**
 * Find user by email.
 */
export async function findUserByEmail(email: string): Promise<UserRecord | null> {
  const result = await query<UserRecord>(
    `SELECT id, email, password_hash, full_name, created_at, updated_at
     FROM users
     WHERE email = $1`,
    [email]
  );

  return result.rows[0] ?? null;
}

/**
 * Find user by ID.
 */
export async function findUserById(id: string): Promise<UserRecord | null> {
  const result = await query<UserRecord>(
    `SELECT id, email, password_hash, full_name, created_at, updated_at
     FROM users
     WHERE id = $1`,
    [id]
  );

  return result.rows[0] ?? null;
}

/**
 * Update user's password hash.
 */
export async function updatePasswordHash(
  client: PoolClient | null,
  userId: string,
  newPasswordHash: string
): Promise<void> {
  const queryFn = client
    ? (text: string, params?: unknown[]) => queryWithClient(client, text, params)
    : query;

  await queryFn(
    `UPDATE users SET password_hash = $1 WHERE id = $2`,
    [newPasswordHash, userId]
  );

  logger.debug({ userId }, 'Password hash updated');
}

/**
 * Check if email exists.
 */
export async function emailExists(email: string): Promise<boolean> {
  const result = await query<{ exists: boolean }>(
    `SELECT EXISTS(SELECT 1 FROM users WHERE email = $1) as exists`,
    [email]
  );

  return result.rows[0]?.exists ?? false;
}