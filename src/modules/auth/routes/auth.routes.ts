import { Router } from 'express';
import { z } from 'zod';
import * as auth from '../controllers/auth.controller.js';
import { authenticate } from '../middleware/auth.middleware.js';
import { registerSchema, loginSchema, changePasswordSchema } from '../validation/auth.schema.js';
import { validate } from '../../../shared/middleware/validate.js';
import { cookieGuard, throttle } from '../../../shared/middleware/security.js';

const router = Router();
const empty = validate(z.object({ body: z.object({}).strict().default({}) }));
router.post('/register', throttle('register'), validate(registerSchema), auth.registerController);
router.post('/login', throttle('login'), validate(loginSchema), auth.loginController);
router.post('/refresh', cookieGuard, throttle('refresh'), empty, auth.refreshController);
router.post('/logout', cookieGuard, empty, auth.logoutController);
router.get('/profile', authenticate, auth.profileController);
router.post(
  '/change-password',
  authenticate,
  validate(changePasswordSchema),
  auth.changePasswordController
);
router.get('/sessions', authenticate, auth.sessionsController);
router.delete(
  '/sessions/:sessionId',
  authenticate,
  validate(z.object({ params: z.object({ sessionId: z.string().uuid().toLowerCase() }) })),
  auth.revokeController
);
export default router;
