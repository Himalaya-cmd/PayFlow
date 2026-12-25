import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { it, expect } from 'vitest';
import { app, funded, send, checkState } from './transfer-fixtures.js';
import { query } from '../src/shared/database/index.js';
import { security } from '../src/shared/config/security.js';

const root = '/api/v1/auth';
const browser = { Origin: security.origin, 'X-PayFlow-CSRF': '1' };
const post = (path: string) =>
  request(app)
    .post(root + path)
    .set(browser);
const profile = (token: string) =>
  request(app)
    .get(root + '/profile')
    .auth(token, { type: 'bearer' });
const cookie = (r: request.Response) => r.headers['set-cookie'][0].split(';')[0];
const refresh = (c: string) => post('/refresh').set('Cookie', c);
async function account() {
  const credentials = { email: randomUUID() + '@example.org', password: randomUUID() };
  const registered = await post('/register')
    .send({ ...credentials, fullName: 'Session' })
    .expect(201);
  return { credentials, registered, login: () => post('/login').send(credentials).expect(200) };
}

it('serializes simultaneous rotation and commits reuse revocation for just that session', async () => {
  const { registered, login } = await account();
  const other = await login();
  const original = cookie(registered);
  expect(registered.headers['set-cookie'][0]).toMatch(/HttpOnly.*SameSite=Strict/);
  expect(original).toMatch(/^refreshToken=[\w-]{43}$/);
  expect(registered.body).not.toHaveProperty('refreshToken');
  const results = await Promise.all([refresh(original), refresh(original)]);
  expect(results.map(r => r.status).sort()).toEqual([200, 401]);
  const winner = results.find(r => r.status === 200)!;
  await profile(winner.body.accessToken).expect(401);
  await refresh(cookie(winner)).expect(401);
  await profile(registered.body.accessToken).expect(401);
  await profile(other.body.accessToken).expect(200);
  await refresh(cookie(other)).expect(200);
  const records =
    await query(`SELECT reason,octet_length(digest) AS bytes,consumed_at IS NULL AS unused
    FROM session_refresh JOIN auth_sessions ON session_id=id WHERE reason='replay' ORDER BY unused`);
  expect(records.rows).toEqual([
    { reason: 'replay', bytes: 32, unused: false },
    { reason: 'replay', bytes: 32, unused: true },
  ]);
});

it('isolates session management by owner, enforces logout and absolute expiry', async () => {
  const { registered, login } = await account();
  const second = await login();
  const token = registered.body.accessToken;
  const sessions = (
    await request(app)
      .get(root + '/sessions')
      .auth(token, { type: 'bearer' })
      .expect(200)
  ).body.sessions;
  expect(sessions).toHaveLength(2);
  const id = sessions.find((s: { current: boolean }) => !s.current).id;
  const remove = (access: string) =>
    request(app)
      .delete(root + '/sessions/' + id)
      .auth(access, { type: 'bearer' });
  await remove((await funded(0)).token).expect(404);
  await remove(token).expect(204);
  await profile(second.body.accessToken).expect(401);
  await refresh(cookie(second)).expect(401);
  await post('/logout').set('Cookie', cookie(registered)).expect(200);
  await profile(token).expect(401);
  await refresh(cookie(registered)).expect(401);
  const expired = await login();
  await query("UPDATE auth_sessions SET expires_at=now()-interval '1 second' WHERE user_id=$1", [
    registered.body.user.id,
  ]);
  await profile(expired.body.accessToken).expect(401);
  await refresh(cookie(expired)).expect(401);
});

it('rejects forged origins, simple cookie posts and access cookies, and restricts preflight', async () => {
  const { registered } = await account();
  const c = cookie(registered);
  for (const headers of [
    {},
    { Origin: security.origin },
    { ...browser, Origin: 'null' },
    { ...browser, Origin: security.origin + '.evil' },
  ]) {
    await request(app)
      .post(root + '/refresh')
      .set('Cookie', c)
      .set(headers)
      .expect(403);
  }
  await request(app)
    .post(root + '/logout')
    .set('Cookie', c)
    .expect(403);
  await request(app)
    .post(root + '/login')
    .set('Origin', security.origin)
    .send({})
    .expect(403);
  await request(app)
    .get(root + '/profile')
    .set('Cookie', 'accessToken=' + registered.body.accessToken)
    .expect(401);
  const preflight = (header: string) =>
    request(app)
      .options(root + '/refresh')
      .set('Origin', security.origin)
      .set('Access-Control-Request-Method', 'POST')
      .set('Access-Control-Request-Headers', header);
  await preflight('x-other').expect(403);
  const ok = await preflight('content-type,x-payflow-csrf').expect(204);
  expect(ok.headers['access-control-allow-origin']).toBe(security.origin);
  expect(ok.headers['access-control-allow-credentials']).toBe('true');
  const res = await refresh(c).expect(200);
  expect(res.headers['x-powered-by']).toBeUndefined();
  expect(res.headers['x-content-type-options']).toBe('nosniff');
  expect(res.headers['cache-control']).toBe('no-store');
  await post('/login')
    .send({ data: 'a'.repeat(17000) })
    .expect(413);
  const bad = await post('/login').send({ privateField: 'privateValue' }).expect(400);
  expect(bad.text).not.toMatch(/privateField|privateValue/);
});

it('invalidates all active sessions on password replacement', async () => {
  const { registered, login, credentials } = await account();
  const other = await login();
  await post('/change-password')
    .auth(other.body.accessToken, { type: 'bearer' })
    .send({ currentPassword: credentials.password, newPassword: randomUUID() })
    .expect(200);
  for (const res of [registered, other]) {
    await profile(res.body.accessToken).expect(401);
    await refresh(cookie(res)).expect(401);
  }
  expect(
    (
      await query("SELECT id FROM auth_sessions WHERE user_id=$1 AND reason='password'", [
        registered.body.user.id,
      ])
    ).rowCount
  ).toBe(2);
});

it('enforces concurrent limits in PostgreSQL and retains the original payment after throttling', async () => {
  const saved = { ...security.limits };
  await query('DELETE FROM request_limits');
  try {
    Object.assign(security.limits, { login: 1, register: 1, refresh: 1, payment: 1 });
    for (const endpoint of ['/register', '/login', '/refresh']) {
      const results = await Promise.all(
        Array.from({ length: 3 }, () =>
          post(endpoint).set('X-Forwarded-For', randomUUID()).send({})
        )
      );
      expect(results.map(r => r.status).sort()).toEqual([
        endpoint === '/refresh' ? 401 : 400,
        429,
        429,
      ]);
      expect(Number(results.find(r => r.status === 429)!.headers['retry-after'])).toBeGreaterThan(
        0
      );
    }
    const a = await funded(10),
      b = await funded(0);
    const attempts = await Promise.all([send(a, b, 1), send(a, b, 1)]);
    expect(attempts.map(r => r.status).sort()).toEqual([201, 429]);
    await query("UPDATE request_limits SET resets_at=now() WHERE scope='payment'");
    expect((await send(a, b, 1).expect(201)).body).toEqual(
      attempts.find(r => r.status === 201)!.body
    );
    await checkState(a, b, 9, 1, 1);
  } finally {
    Object.assign(security.limits, saved);
  }
});
