import { randomUUID } from 'node:crypto';
import jwt from 'jsonwebtoken';
import bcrypt from 'bcryptjs';
import request from 'supertest';
import { beforeAll, expect, it } from 'vitest';
import { createApp } from '../src/app.js';
import { config } from '../src/shared/config/index.js';
import { query } from '../src/shared/database/index.js';
import { formatBalance } from '../src/modules/wallets/services/wallet.service.js';

const app = createApp();
const browser = { Origin: 'http://localhost:5173', 'X-PayFlow-CSRF': '1' };
const cookie = (response: request.Response) =>
  response.headers['set-cookie'][0].split(';')[0].split('=')[1];
const rotate = (token: string) =>
  request(app)
    .post('/api/v1/auth/refresh')
    .set(browser)
    .set('Cookie', 'refreshToken=' + token);
const auth = '/api/v1/auth';
const wallet = '/api/v1/wallet';
const password = randomUUID();
const account = { email: 'alice@example.org', fullName: 'Alice', password };
let access: string;
let refresh: string;
let userId: string;
let walletId: string;

beforeAll(async () => {
  const res = await request(app)
    .post(auth + '/register')
    .send({ ...account, email: ' Alice@Example.org ', fullName: ' Alice ' })
    .expect(201);
  access = res.body.accessToken;
  refresh = cookie(res);
  expect(res.body).not.toHaveProperty('refreshToken');
  userId = res.body.user.id;
  expect(res.body.user).toEqual({ id: userId, email: account.email, fullName: 'Alice' });
  const result = await query(
    'SELECT password_hash, wallets.id FROM users JOIN wallets ON users.id=wallets.user_id WHERE users.id=$1',
    [userId]
  );
  expect(result.rows).toHaveLength(1);
  walletId = result.rows[0].id;
  expect(await bcrypt.compare(password, result.rows[0].password_hash)).toBe(true);
});

it('returns the same zero-balance wallet by owner and ID', async () => {
  for (const path of [wallet, wallet + '/' + walletId]) {
    const res = await request(app).get(path).auth(access, { type: 'bearer' }).expect(200);
    expect(res.body.wallet).toMatchObject({
      id: walletId,
      balance: 0,
      currency: 'INR',
      balanceFormatted: '₹0.00',
    });
  }
});

it('formats paise exactly at the safe integer boundary', () => {
  expect(formatBalance(Number.MAX_SAFE_INTEGER)).toBe('₹90071992547409.91');
});

it('allows one concurrent registration and hides other users’ wallets', async () => {
  const bob = { ...account, email: 'bob@example.org' };
  const results = await Promise.all(
    [bob, bob].map(body =>
      request(app)
        .post(auth + '/register')
        .send(body)
    )
  );
  expect(results.map(r => r.status).sort()).toEqual([201, 409]);
  const token = results.find(r => r.status === 201)!.body.accessToken;
  await request(app)
    .get(wallet + '/' + walletId)
    .auth(token, { type: 'bearer' })
    .expect(404);
  await request(app)
    .get(wallet + '/invalid')
    .auth(token, { type: 'bearer' })
    .expect(400);
  const rows = await query(
    'SELECT wallets.id FROM users JOIN wallets ON wallets.user_id=users.id WHERE email=$1',
    [bob.email]
  );
  expect(rows.rows).toHaveLength(1);
});

it('returns conflict for a normalized duplicate', async () => {
  await request(app)
    .post(auth + '/register')
    .send({ ...account, email: account.email.toUpperCase() })
    .expect(409);
});

it.each([
  { email: 'bad' },
  { fullName: '  ' },
  { password: 'short' },
  { password: '🙂'.repeat(19) },
])('rejects malformed registration %#', async invalid => {
  const res = await request(app)
    .post(auth + '/register')
    .send({ ...account, ...invalid })
    .expect(400);
  expect(res.body.error.code).toBe('VALIDATION_ERROR');
});

it('handles malformed JSON without reflecting input', async () => {
  const res = await request(app)
    .post(auth + '/login')
    .type('json')
    .send('{"password":')
    .expect(400);
  expect(res.body.error.code).toBe('VALIDATION_ERROR');
});

it('logs in and reads only public profile fields', async () => {
  const login = await request(app)
    .post(auth + '/login')
    .send({ email: account.email, password })
    .expect(200);
  const profile = await request(app)
    .get(auth + '/profile')
    .auth(login.body.accessToken, { type: 'bearer' })
    .expect(200);
  expect(profile.body).toEqual({ id: userId, email: account.email, fullName: account.fullName });
});

it('rejects both incorrect and unknown credentials', async () => {
  for (const email of [account.email, 'missing@example.org']) {
    const res = await request(app)
      .post(auth + '/login')
      .send({ email, password: randomUUID() })
      .expect(401);
    expect(res.body.error.code).toBe('AUTHENTICATION_ERROR');
  }
});

it('requires access credentials', async () => {
  await request(app).get(wallet).expect(401);
  await request(app)
    .get(auth + '/profile')
    .expect(401);
});

it('rejects invalid, expired, incomplete and wrong-purpose tokens', async () => {
  const claims = {
    version: 0,
    sid: (jwt.decode(access) as jwt.JwtPayload)['sid'],
    sub: userId,
    email: account.email,
    type: 'access',
  };
  const expired = jwt.sign(claims, config.jwt.accessSecret, { expiresIn: -1 });
  const incomplete = jwt.sign(claims, config.jwt.accessSecret);
  for (const token of ['invalid', expired, incomplete, refresh]) {
    const res = await request(app).get(wallet).auth(token, { type: 'bearer' }).expect(401);
    expect(res.body.error.code).toBe('AUTHENTICATION_ERROR');
  }
});

it('requires the HttpOnly cookie, rejects body credentials and rotates on use', async () => {
  await rotate(access).expect(401);
  await request(app)
    .post(auth + '/refresh')
    .set(browser)
    .send({ refreshToken: refresh })
    .expect(400);
  const response = await rotate(refresh).expect(200);
  expect(response.body).not.toHaveProperty('refreshToken');
  expect(cookie(response)).not.toBe(refresh);
  refresh = cookie(response);
  await request(app)
    .post(auth + '/refresh')
    .set(browser)
    .expect(401);
});

it('validates a password change and verifies the replacement', async () => {
  const change = () =>
    request(app)
      .post(auth + '/change-password')
      .auth(access, { type: 'bearer' });
  await change().send({ currentPassword: password, newPassword: 12345678 }).expect(400);
  const newPassword = randomUUID();
  const competing = randomUUID();
  const attempts = await Promise.all(
    [newPassword, competing].map(value =>
      change().send({ currentPassword: password, newPassword: value })
    )
  );
  expect(attempts.map(r => r.status).sort()).toEqual([200, 401]);
  await request(app).get(wallet).auth(access, { type: 'bearer' }).expect(401);
  await rotate(refresh).expect(401);
  await request(app)
    .post(auth + '/login')
    .send({ email: account.email, password })
    .expect(401);
  const winner = attempts[0].status === 200 ? newPassword : competing;
  const loser = winner === competing ? newPassword : competing;
  await request(app)
    .post(auth + '/login')
    .send({ email: account.email, password: loser })
    .expect(401);
  const login = await request(app)
    .post(auth + '/login')
    .send({ email: account.email, password: winner })
    .expect(200);
  await request(app).get(wallet).auth(login.body.accessToken, { type: 'bearer' }).expect(200);
  await rotate(cookie(login)).expect(200);
  expect(
    (await query('SELECT token_version FROM users WHERE id=$1', [userId])).rows[0].token_version
  ).toBe(1);
});

it('rolls back the user when PostgreSQL refuses wallet creation', async () => {
  await query('ALTER TABLE wallets ADD CONSTRAINT reject_test_wallet CHECK (false) NOT VALID');
  try {
    const email = 'rollback@example.org';
    const res = await request(app)
      .post(auth + '/register')
      .send({ ...account, email })
      .expect(500);
    expect(res.body.error.code).toBe('INTERNAL_ERROR');
    expect((await query('SELECT id FROM users WHERE email=$1', [email])).rowCount).toBe(0);
  } finally {
    await query('ALTER TABLE wallets DROP CONSTRAINT reject_test_wallet');
  }
});

it('preserves mixed-case legacy accounts and rejects a conflicting insert', async () => {
  const email = 'Legacy@example.org';
  const hash = await bcrypt.hash(password, 12);
  await query('INSERT INTO users (full_name,email,password_hash) VALUES ($1,$2,$3)', [
    'Legacy',
    email,
    hash,
  ]);
  const login = await request(app)
    .post(auth + '/login')
    .send({ email, password })
    .expect(200);
  await request(app).get(wallet).auth(login.body.accessToken, { type: 'bearer' }).expect(404);
  expect(
    (await query('SELECT id FROM wallets WHERE user_id=$1', [login.body.user.id])).rowCount
  ).toBe(0);
  await request(app)
    .post(auth + '/register')
    .send({ ...account, email: email.toLowerCase() })
    .expect(409);
});

it('keeps credentials out of caches and clears the refresh cookie on logout', async () => {
  const response = await request(app)
    .post(auth + '/logout')
    .set(browser)
    .set('Cookie', 'refreshToken=' + refresh)
    .expect(200);
  expect(response.headers['cache-control']).toBe('no-store');
  expect(response.headers['set-cookie'][0].startsWith('refreshToken=;')).toBe(true);
});

it('returns a controlled response for oversized JSON', async () => {
  await request(app)
    .post(auth + '/login')
    .send({ data: 'a'.repeat(110000) })
    .expect(413);
});
