/**
 * PayFlow Auth Controller
 *
 * HTTP request handlers for authentication endpoints.
 */

import type { Request, Response, RequestHandler } from 'express';
import { asyncHandler } from '../../../shared/middleware/index.js';
import { register, login, refresh, logout, getProfile, changePassword } from '../services/auth.service.js';

/**
 * POST /auth/register
 * Register a new user.
 */
export const registerController: RequestHandler = asyncHandler(async (req: Request, res: Response) => {
  const { email, password, fullName } = req.body as { email: string; password: string; fullName: string };

  const result = await register(email, password, fullName);

  // Set refresh token as httpOnly cookie (optional, also returned in body)
  res.cookie('refreshToken', result.tokens.refreshToken, {
    httpOnly: true,
    secure: process.env['NODE_ENV'] === 'production',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000, // 7 days
  });

  res.status(201).json({
    user: result.user,
    accessToken: result.tokens.accessToken,
    refreshToken: result.tokens.refreshToken,
  });
});

/**
 * POST /auth/login
 * Login with email and password.
 */
export const loginController: RequestHandler = asyncHandler(async (req: Request, res: Response) => {
  const { email, password } = req.body as { email: string; password: string };

  const result = await login(email, password);

  res.cookie('refreshToken', result.tokens.refreshToken, {
    httpOnly: true,
    secure: process.env['NODE_ENV'] === 'production',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({
    user: result.user,
    accessToken: result.tokens.accessToken,
    refreshToken: result.tokens.refreshToken,
  });
});

/**
 * POST /auth/refresh
 * Refresh access token using refresh token.
 */
export const refreshController: RequestHandler = asyncHandler(async (req: Request, res: Response) => {
  // Accept refresh token from body or cookie
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  const refreshToken = (req.body as { refreshToken?: string }).refreshToken ?? cookies?.['refreshToken'];

  if (!refreshToken) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Refresh token required' } });
    return;
  }

  const tokens = await refresh(refreshToken);

  res.cookie('refreshToken', tokens.refreshToken, {
    httpOnly: true,
    secure: process.env['NODE_ENV'] === 'production',
    sameSite: 'lax',
    maxAge: 7 * 24 * 60 * 60 * 1000,
  });

  res.json({
    accessToken: tokens.accessToken,
    refreshToken: tokens.refreshToken,
  });
});

/**
 * POST /auth/logout
 * Logout (clears refresh token cookie).
 */
export const logoutController: RequestHandler = asyncHandler((req: Request, res: Response) => {
  const cookies = req.cookies as Record<string, string | undefined> | undefined;
  const refreshToken = (req.body as { refreshToken?: string }).refreshToken ?? cookies?.['refreshToken'];

  logout(refreshToken);

  res.clearCookie('refreshToken', {
    httpOnly: true,
    secure: process.env['NODE_ENV'] === 'production',
    sameSite: 'lax',
  });

  res.json({ message: 'Logged out successfully' });
});

/**
 * GET /auth/profile
 * Get authenticated user's profile.
 */
export const profileController: RequestHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ error: { code: 'AUTHENTICATION_ERROR', message: 'Not authenticated' } });
    return;
  }

  const profile = await getProfile(userId);
  if (!profile) {
    res.status(404).json({ error: { code: 'NOT_FOUND', message: 'User not found' } });
    return;
  }

  res.json(profile);
});

/**
 * POST /auth/change-password
 * Change password for authenticated user.
 */
export const changePasswordController: RequestHandler = asyncHandler(async (req: Request, res: Response) => {
  const userId = req.user?.id;
  if (!userId) {
    res.status(401).json({ error: { code: 'AUTHENTICATION_ERROR', message: 'Not authenticated' } });
    return;
  }

  const { currentPassword, newPassword } = req.body as { currentPassword: string; newPassword: string };

  if (!currentPassword || !newPassword) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'Current and new password required' } });
    return;
  }

  if (newPassword.length < 8) {
    res.status(400).json({ error: { code: 'VALIDATION_ERROR', message: 'New password must be at least 8 characters' } });
    return;
  }

  await changePassword(userId, currentPassword, newPassword);

  res.json({ message: 'Password changed successfully' });
});