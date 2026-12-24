/**
 * PayFlow Auth Routes
 */

import { Router } from 'express';
import {
  registerController,
  loginController,
  refreshController,
  logoutController,
  profileController,
  changePasswordController,
} from '../controllers/auth.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { registerSchema, loginSchema, refreshSchema, logoutSchema, changePasswordSchema } from '../validation/auth.schema.js';
import { validate } from '../../../shared/middleware/validate.js';

const router = Router();

/**
 * @openapi
 * /auth/register:
 *   post:
 *     summary: Register a new user
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password, fullName]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               password:
 *                 type: string
 *                 minLength: 8
 *               fullName:
 *                 type: string
 *     responses:
 *       201:
 *         description: User created with tokens
 *       409:
 *         description: Email already registered
 */
// eslint-disable-next-line @typescript-eslint/no-misused-promises
router.post('/register', validate(registerSchema), registerController);

/**
 * @openapi
 * /auth/login:
 *   post:
 *     summary: Login with email and password
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [email, password]
 *             properties:
 *               email:
 *                 type: string
 *                 format: email
 *               password:
 *                 type: string
 *     responses:
 *       200:
 *         description: Login successful with tokens
 *       401:
 *         description: Invalid credentials
 */
// eslint-disable-next-line @typescript-eslint/no-misused-promises
router.post('/login', validate(loginSchema), loginController);

/**
 * @openapi
 * /auth/refresh:
 *   post:
 *     summary: Refresh access token
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [refreshToken]
 *             properties:
 *               refreshToken:
 *                 type: string
 *     responses:
 *       200:
 *         description: New tokens
 *       401:
 *         description: Invalid or expired refresh token
 */
// eslint-disable-next-line @typescript-eslint/no-misused-promises
router.post('/refresh', validate(refreshSchema), refreshController);

/**
 * @openapi
 * /auth/logout:
 *   post:
 *     summary: Logout
 *     requestBody:
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             properties:
 *               refreshToken:
 *                 type: string
 *     responses:
 *       200:
 *         description: Logged out
 */
// eslint-disable-next-line @typescript-eslint/no-misused-promises
router.post('/logout', validate(logoutSchema), logoutController);

/**
 * @openapi
 * /auth/profile:
 *   get:
 *     summary: Get authenticated user profile
 *     security:
 *       - bearerAuth: []
 *     responses:
 *       200:
 *         description: User profile
 *       401:
 *         description: Not authenticated
 */
router.get('/profile', authenticate, profileController);

/**
 * @openapi
 * /auth/change-password:
 *   post:
 *     summary: Change password
 *     security:
 *       - bearerAuth: []
 *     requestBody:
 *       required: true
 *       content:
 *         application/json:
 *           schema:
 *             type: object
 *             required: [currentPassword, newPassword]
 *             properties:
 *               currentPassword:
 *                 type: string
 *               newPassword:
 *                 type: string
 *                 minLength: 8
 *     responses:
 *       200:
 *         description: Password changed
 *       400:
 *         description: Validation error
 *       401:
 *         description: Invalid current password
 */
// eslint-disable-next-line @typescript-eslint/no-misused-promises
router.post('/change-password', authenticate, validate(changePasswordSchema), changePasswordController);

export default router;