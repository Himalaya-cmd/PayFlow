import { QueryClient } from '@tanstack/react-query';
import type { User } from './model';

const root =
  (import.meta.env.VITE_API_ORIGIN ||
    (import.meta.env.PROD ? window.location.origin : 'http://localhost:3000')) + '/api/v1';
export const cache = new QueryClient({
  defaultOptions: {
    queries: { retry: false, staleTime: 8000, networkMode: 'always' },
    mutations: { retry: false, networkMode: 'always' },
  },
});
export class Problem extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}
export function explain(error: unknown) {
  if (error instanceof Problem) return error.message;
  if (import.meta.env.DEV && !import.meta.env.TEST && error instanceof TypeError)
    return (
      'Cannot reach the local API. Check that PayFlow is running at ' +
      new URL(root, window.location.origin).origin +
      ' and that the configured ports match.'
    );
  return 'Could not reach PayFlow. Check your connection and try again.';
}

async function request<T>(
  path: string,
  method = 'GET',
  body?: unknown,
  token?: string,
  cookies = false
): Promise<T> {
  const headers = new Headers();
  if (method !== 'GET') headers.set('X-PayFlow-CSRF', '1');
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  if (token) headers.set('Authorization', 'Bearer ' + token);
  const response = await fetch(root + path, {
    method,
    headers,
    body: JSON.stringify(body),
    credentials: cookies ? 'include' : 'omit',
    signal: AbortSignal.timeout(20000),
    cache: 'no-store',
    redirect: 'error',
  });
  if (response.status === 204) return undefined as T;
  const json = await response.json();
  if (!response.ok) {
    const status = response.status,
      code = json?.error?.code ?? 'UNKNOWN';
    const messages: Record<number, string> = {
      400: 'Check the details and try again.',
      401: 'Your session has expired. Sign in again.',
      403: 'Request blocked. Check that this site is the configured PayFlow origin.',
      404: 'This item is unavailable.',
      409: 'These details conflict with an existing record.',
      422: 'This transfer was declined.',
      429:
        'Too many requests. Try again in ' +
        Number(response.headers.get('Retry-After') || 60) +
        ' seconds.',
    };
    let message = messages[status] ?? 'PayFlow could not finish this request. Please try again.';
    if (path === '/auth/login' && status === 401) message = 'Incorrect email or password.';
    if (path.startsWith('/gateway/checkout/') && status === 422)
      message = 'Check the expiry, wallet balance and safety limits before trying again.';
    if (path.startsWith('/gateway/checkout/') && status === 403)
      message = 'Use a separate customer profile to pay this order.';
    if (path.startsWith('/gateway/orders') && status === 409)
      message = 'This reference already belongs to another order. Check your order history.';
    if (path.endsWith('/returns') && status === 422)
      message =
        json.rejection === 'limit'
          ? 'This exceeds the remaining amount. Refresh to check prior returns.'
          : 'Return declined. Check funds and safety limits.';
    if (path === '/auth/register' && status === 409)
      message = 'Registration unavailable. Try signing in instead.';
    if (path === '/auth/change-password' && status === 401)
      message = 'Check your current password.';
    if (path === '/transfers') {
      if (status === 404) message = 'Wallet not found. Check the recipient wallet ID.';
      if (code === 'PAYMENT_BLOCKED') message = 'This payment was declined by the safety policy.';
      if (json.error?.rule === 'sufficient_balance')
        message = 'Insufficient funds. Choose a smaller amount.';
      if (status === 409)
        message = 'Payment details conflict. Check your history before making another payment.';
    }
    throw new Problem(status, code, message);
  }
  return json as T;
}

// Only a random generation and interruption flag cross tabs, never credentials.
const generation = 'payflow.session';
const rotating = 'payflow.rotation';
const sessionLock = 'payflow-cookie';
const active = () => localStorage.getItem(generation);
function locked<T>(fn: () => Promise<T>) {
  if (!navigator.locks)
    throw new Problem(0, 'UNSUPPORTED', 'Use a browser with Web Locks on localhost or HTTPS.');
  return navigator.locks.request(sessionLock, fn);
}

type Auth =
  | { status: 'starting' }
  | { status: 'guest'; message?: string }
  | { status: 'ready'; user: User; generation: string };
let state: Auth = { status: 'starting' };
let token = '';
const listeners = new Set<() => void>();
export const snapshot = () => state;
export function subscribe(fn: () => void) {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
}
function replace(value: Auth, access = '') {
  cache.clear();
  token = access;
  state = value;
  listeners.forEach(fn => fn());
}
function exit(message?: string) {
  localStorage.setItem(generation, 'out');
  replace({ status: 'guest', message });
}
function sync() {
  if (state.status === 'ready' && active() !== state.generation)
    replace({ status: 'guest', message: 'Your session changed in another tab. Sign in again.' });
}
window.addEventListener('storage', sync);
window.addEventListener('pageshow', sync);
const expired = () => new Problem(401, 'SESSION', 'Your session has expired. Sign in again.');
function ensure(epoch: string) {
  sync();
  if (state.status !== 'ready' || state.generation !== epoch) throw expired();
}

// Every rotation holds the same origin-wide lock through Set-Cookie processing.
// If a tab crashes mid-rotation, refuse to replay a possibly consumed cookie.
async function rotate() {
  if (localStorage.getItem(rotating)) {
    exit('Refresh interrupted. Please sign in again.');
    throw expired();
  }
  localStorage.setItem(rotating, '1');
  try {
    const result = await request<{ accessToken: string }>(
      '/auth/refresh',
      'POST',
      undefined,
      undefined,
      true
    );
    localStorage.removeItem(rotating);
    return result.accessToken;
  } catch (error) {
    if (error instanceof Problem && error.status < 500) localStorage.removeItem(rotating);
    if (!(error instanceof Problem && error.status === 429)) exit('Please sign in again.');
    throw error;
  }
}
export async function start() {
  try {
    await locked(async () => {
      if (active() === 'out' || !active()) {
        replace({ status: 'guest' });
        return;
      }
      const access = await rotate();
      const user = await request<User>('/auth/profile', 'GET', undefined, access);
      replace({ status: 'ready', user, generation: active()! }, access);
    });
  } catch (error) {
    replace({ status: 'guest', message: explain(error) });
  }
}
export async function signIn(mode: 'login' | 'register', data: unknown) {
  await locked(async () => {
    const result = await request<{ user: User; accessToken: string }>(
      '/auth/' + mode,
      'POST',
      data,
      undefined,
      true
    );
    const id = crypto.randomUUID();
    localStorage.setItem(generation, id);
    localStorage.removeItem(rotating);
    replace({ status: 'ready', user: result.user, generation: id }, result.accessToken);
  });
}

async function renew(epoch: string, previous: string) {
  ensure(epoch);
  if (token !== previous) return;
  const access = await rotate();
  const owner = await request<User>('/auth/profile', 'GET', undefined, access);
  ensure(epoch);
  if (state.status !== 'ready' || owner.id !== state.user.id) {
    exit('Account changed. Please sign in.');
    throw expired();
  }
  token = access;
}

// Capture the authorizing generation. A delayed 401 cannot replay an old user's
// payment under a newly logged-in account.
export async function api<T>(path: string, method = 'GET', body?: unknown): Promise<T> {
  if (state.status !== 'ready') throw expired();
  const epoch = state.generation;
  ensure(epoch);
  const previous = token;
  try {
    const result = await request<T>(path, method, body, previous);
    ensure(epoch);
    return result;
  } catch (error) {
    if (!(error instanceof Problem && error.status === 401)) throw error;
    await locked(() => renew(epoch, previous));
    ensure(epoch);
    const result = await request<T>(path, method, body, token);
    ensure(epoch);
    return result;
  }
}
export async function endSession(path = '/auth/logout', body?: unknown) {
  if (state.status !== 'ready') throw expired();
  const epoch = state.generation;
  await locked(async () => {
    ensure(epoch);
    const logout = path === '/auth/logout';
    try {
      if (!logout) await renew(epoch, token);
      await request(
        path,
        path.startsWith('/auth/sessions/') ? 'DELETE' : 'POST',
        body,
        logout ? undefined : token,
        true
      );
    } catch (error) {
      if (!logout) throw error;
      if (!(error instanceof Problem && error.status === 401)) {
        exit(
          'Signed out locally. Server revocation was not confirmed. Sign in and revoke the previous session.'
        );
        return;
      }
    }
    exit(logout ? 'Signed out.' : 'Session ended. Please sign in again.');
  });
}
