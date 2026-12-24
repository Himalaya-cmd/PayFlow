import { z } from 'zod';

const email = z.string().trim().max(255).email().toLowerCase();
const password = z.string().min(1).refine(value => Buffer.byteLength(value, 'utf8') <= 72,
  'Password exceeds the bcrypt limit of 72 bytes');
const newPassword = z.string().min(8).pipe(password);

export const registerSchema = z.object({
  body: z.object({ email, password: newPassword, fullName: z.string().trim().min(1).max(255) }),
});
export const loginSchema = z.object({ body: z.object({ email, password }) });
export const changePasswordSchema = z.object({
  body: z.object({ currentPassword: password, newPassword }),
});

// Controllers can also read the HttpOnly cookie.
export const refreshSchema = z.object({
  body: z.object({ refreshToken: z.string().min(1).optional() }).default({}),
});
export const logoutSchema = refreshSchema;

export type RegisterInput = z.infer<typeof registerSchema>['body'];
export type LoginInput = z.infer<typeof loginSchema>['body'];
export type RefreshInput = z.infer<typeof refreshSchema>['body'];
export type LogoutInput = z.infer<typeof logoutSchema>['body'];