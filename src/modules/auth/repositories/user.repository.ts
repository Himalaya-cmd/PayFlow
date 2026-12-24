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
  token_version: number;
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
     RETURNING id, email, password_hash, token_version, full_name, created_at, updated_at`,
    [input.email, input.passwordHash, input.fullName]
  );

  const user = result.rows[0];
  if (!user) throw new Error('User creation failed');
  logger.debug({ userId: user.id }, 'User created');
  return user;
}

/**
 * Find user by email.
 */
export async function findUserByEmail(email: string): Promise<UserRecord | null> {
  const result = await query<UserRecord>(
    `SELECT id, email, password_hash, token_version, full_name, created_at, updated_at
     FROM users
     WHERE lower(email) = $1`,
    [email]
  );

  return result.rows[0] ?? null;
}

/**
 * Find user by ID.
 */
export async function findUserById(id: string): Promise<UserRecord | null> {
  const result = await query<UserRecord>(
    `SELECT id, email, password_hash, token_version, full_name, created_at, updated_at
     FROM users
     WHERE id = $1`,
    [id]
  );

  return result.rows[0] ?? null;
}

export async function updatePasswordHash(
  userId: string,
  expectedHash: string,
  newPasswordHash: string
): Promise<boolean> {
  const result = await query(
    `UPDATE users SET password_hash = $1, token_version = token_version + 1
     WHERE id = $2 AND password_hash = $3`,
    [newPasswordHash, userId, expectedHash]
  );
  return result.rowCount === 1;
}

export async function hasCurrentVersion(id: string, version: number): Promise<boolean> {
  const result = await query('SELECT 1 FROM users WHERE id = $1 AND token_version = $2', [id, version]);
  return result.rowCount === 1;
}
