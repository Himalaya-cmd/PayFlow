import { randomBytes } from 'node:crypto';
import {
  createUser,
  findUserByEmail,
  findUserById,
  updatePasswordHash,
  type UserRecord,
} from '../repositories/user.repository.js';
import { openSession } from '../repositories/session.repository.js';
import { createWallet } from '../../wallets/repositories/wallet.repository.js';
import { withTransaction } from '../../../shared/database/index.js';
import { hashPassword, verifyPassword } from '../../../shared/utils/crypto.js';
import { AuthenticationError, ConflictError, NotFoundError } from '../../../shared/errors/index.js';

function profile(user: UserRecord) {
  return { id: user.id, email: user.email, fullName: user.full_name };
}

export async function register(email: string, password: string, fullName: string) {
  const passwordHash = await hashPassword(password);
  try {
    return await withTransaction(async client => {
      const user = await createUser(client, { email, passwordHash, fullName });
      await createWallet(client, { userId: user.id });
      return {
        user: profile(user),
        tokens: await openSession(client, user.id, user.token_version),
      };
    });
  } catch (error) {
    if (
      error instanceof Error &&
      'code' in error &&
      error.code === '23505' &&
      'constraint' in error &&
      (error.constraint === 'users_email_key' || error.constraint === 'users_lower_email_key')
    ) {
      throw new ConflictError('Registration unavailable');
    }
    throw error;
  }
}

// Use the same bcrypt cost even for an unknown account.
const dummy = hashPassword(randomBytes(32).toString('hex'));
export async function login(email: string, password: string) {
  const user = await findUserByEmail(email);
  const valid = await verifyPassword(password, user?.password_hash ?? (await dummy));
  if (!valid || !user) throw new AuthenticationError('Invalid credentials');
  const tokens = await withTransaction(client => openSession(client, user.id, user.token_version));
  return { user: profile(user), tokens };
}

export async function getProfile(id: string) {
  const user = await findUserById(id);
  if (!user) throw new NotFoundError('User');
  return profile(user);
}

export async function changePassword(id: string, currentPassword: string, newPassword: string) {
  const user = await findUserById(id);
  if (!user || !(await verifyPassword(currentPassword, user.password_hash)))
    throw new AuthenticationError('Invalid credentials');
  if (!(await updatePasswordHash(id, user.password_hash, await hashPassword(newPassword))))
    throw new AuthenticationError('Credentials have changed. Sign in again');
}
