import type { Request, Response, CookieOptions } from 'express';
import { config } from '../../../shared/config/index.js';
import { asyncHandler } from '../../../shared/middleware/asyncHandler.js';
import { AuthenticationError, NotFoundError } from '../../../shared/errors/index.js';
import { register, login, getProfile, changePassword } from '../services/auth.service.js';
import { rotate, logout, listSessions, revoke } from '../repositories/session.repository.js';
import type { RegisterInput, LoginInput } from '../validation/auth.schema.js';

const secure = config.nodeEnv === 'production';
const cookie = secure ? '__Host-payflow-refresh' : 'refreshToken';
const settings: CookieOptions = {
  httpOnly: true,
  secure,
  sameSite: 'strict',
  path: secure ? '/' : '/api/v1/auth',
};

function credential(req: Request) {
  const value: unknown = req.cookies?.[cookie];
  if (typeof value !== 'string' || !/^[\w-]{43}$/.test(value))
    throw new AuthenticationError('Invalid or expired session');
  return value;
}
function owner(req: Request) {
  if (!req.user) throw new AuthenticationError();
  return req.user;
}

function respond(
  res: Response,
  tokens: Awaited<ReturnType<typeof rotate>>,
  user?: Awaited<ReturnType<typeof getProfile>>
) {
  res.cookie(cookie, tokens.refreshToken, { ...settings, expires: tokens.expiresAt });
  res.json({ user, accessToken: tokens.accessToken });
}
export const registerController = asyncHandler(async (req, res) => {
  const { email, password, fullName } = req.body as RegisterInput;
  const result = await register(email, password, fullName);
  respond(res.status(201), result.tokens, result.user);
});
export const loginController = asyncHandler(async (req, res) => {
  const { email, password } = req.body as LoginInput;
  const result = await login(email, password);
  respond(res, result.tokens, result.user);
});
export const refreshController = asyncHandler(async (req, res) => {
  respond(res, await rotate(credential(req)));
});
export const logoutController = asyncHandler(async (req, res) => {
  await logout(credential(req));
  res.clearCookie(cookie, settings).json({ message: 'Logged out successfully' });
});
export const profileController = asyncHandler(async (req, res) => {
  res.json(await getProfile(owner(req).id));
});
export const changePasswordController = asyncHandler(async (req, res) => {
  const { currentPassword, newPassword } = req.body as {
    currentPassword: string;
    newPassword: string;
  };
  await changePassword(owner(req).id, currentPassword, newPassword);
  res.clearCookie(cookie, settings).json({ message: 'Password changed successfully' });
});
export const sessionsController = asyncHandler(async (req, res) => {
  const user = owner(req);
  res.json({ sessions: await listSessions(user.id, user.sessionId) });
});
export const revokeController = asyncHandler(async (req, res) => {
  const user = owner(req);
  const id = req.params['sessionId'];
  if (!id || !(await revoke(user.id, id))) throw new NotFoundError('Session');
  if (user.sessionId === id) res.clearCookie(cookie, settings);
  res.sendStatus(204);
});
