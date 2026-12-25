import { createHmac, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import { config } from '../../../shared/config/index.js';
import { query, withTransaction } from '../../../shared/database/index.js';
import { AuthenticationError } from '../../../shared/errors/index.js';
import { generateAccessToken, type JwtPayload } from '../../../shared/utils/crypto.js';

interface Session {
  id: string;
  user_id: string;
  token_version: number;
  expires_at: Date;
}

function digest(secret: string) {
  return createHmac('sha256', config.jwt.refreshSecret).update(secret).digest();
}
async function issue(client: PoolClient, s: Session, email: string) {
  const refreshToken = randomBytes(32).toString('base64url');
  await client.query('INSERT INTO session_refresh(session_id,digest) VALUES($1,$2)', [
    s.id,
    digest(refreshToken),
  ]);
  return {
    refreshToken,
    expiresAt: s.expires_at,
    accessToken: generateAccessToken(s.user_id, email, s.token_version, s.id),
  };
}

export async function openSession(client: PoolClient, userId: string, version: number) {
  // Serialize login against a password change after bcrypt finishes.
  const owner = await client.query<{ email: string }>(
    'SELECT email FROM users WHERE id=$1 AND token_version=$2 FOR SHARE',
    [userId, version]
  );
  if (!owner.rows[0]) throw new AuthenticationError('Invalid credentials');
  const created = await client.query<Session>(
    `INSERT INTO auth_sessions(user_id,token_version,expires_at)
    VALUES($1,$2,clock_timestamp()+make_interval(secs=>$3)) RETURNING *`,
    [userId, version, config.jwt.refreshExpiry]
  );
  return issue(client, created.rows[0]!, owner.rows[0].email);
}
export async function activeSession(token: JwtPayload) {
  return (
    (
      await query(
        `SELECT 1 FROM auth_sessions s JOIN users u ON s.user_id=u.id
    WHERE s.id=$1 AND s.user_id=$2 AND s.token_version=$3 AND u.token_version=s.token_version
    AND s.revoked_at IS NULL AND s.expires_at>clock_timestamp()`,
        [token.sid, token.sub, token.version]
      )
    ).rowCount === 1
  );
}
export async function rotate(secret: string) {
  const hash = digest(secret);
  const tokens = await withTransaction(async client => {
    const s = (
      await client.query<Session & { email: string }>(
        `SELECT s.*,u.email FROM auth_sessions s
      JOIN session_refresh r ON r.session_id=s.id JOIN users u ON u.id=s.user_id
      WHERE r.digest=$1 AND s.revoked_at IS NULL AND u.token_version=s.token_version
      AND s.expires_at>clock_timestamp() FOR UPDATE OF s`,
        [hash]
      )
    ).rows[0];
    if (!s) return null;
    // A fresh statement sees any competing rotation committed during the lock wait.
    const used = await client.query(
      `UPDATE session_refresh SET consumed_at=clock_timestamp()
      WHERE digest=$1 AND consumed_at IS NULL`,
      [hash]
    );
    if (used.rowCount !== 1) {
      await client.query(
        "UPDATE auth_sessions SET revoked_at=clock_timestamp(),reason='replay' WHERE id=$1",
        [s.id]
      );
      return null;
    }
    return issue(client, s, s.email);
  });
  // Commit revocation before returning the error.
  if (!tokens) throw new AuthenticationError('Invalid or expired session');
  return tokens;
}
export async function logout(secret: string) {
  await query(
    `UPDATE auth_sessions SET revoked_at=clock_timestamp(),reason='logout'
    WHERE id=(SELECT session_id FROM session_refresh WHERE digest=$1) AND revoked_at IS NULL`,
    [digest(secret)]
  );
}
export async function listSessions(userId: string, current: string) {
  return (
    await query(
      `SELECT id,created_at AS "createdAt",expires_at AS "expiresAt",id=$2 AS current
    FROM auth_sessions WHERE user_id=$1 AND revoked_at IS NULL AND expires_at>now()
    ORDER BY created_at DESC,id`,
      [userId, current]
    )
  ).rows;
}
export async function revoke(userId: string, id: string) {
  return (
    (
      await query(
        `UPDATE auth_sessions SET revoked_at=clock_timestamp(),reason='manual'
    WHERE user_id=$1 AND id=$2 AND revoked_at IS NULL AND expires_at>now()`,
        [userId, id]
      )
    ).rowCount === 1
  );
}
