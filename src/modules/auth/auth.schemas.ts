import { z } from 'zod';

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));

/**
 * bcrypt only uses the first 72 BYTES and silently ignores the rest, so cap by bytes (not characters:
 * Arabic/Turkish characters take 2+ bytes). Min 10 chars; no composition rules (NIST 800-63B).
 */
export const newPassword = z
  .string()
  .min(10, 'Password must be at least 10 characters')
  .refine((p) => Buffer.byteLength(p, 'utf8') <= 72, 'Password is too long (max 72 bytes)');

const token = z.string().min(20).max(200);
const locale = z.enum(['en', 'ar', 'tr']);

export const signupSchema = z.object({
  fullName: z.string().trim().min(2).max(100),
  email,
  password: newPassword,
  companyName: z.string().trim().min(2).max(100),
  locale: locale.default('en'),
});

export const loginSchema = z.object({
  email,
  // No strength rules at login: passwords set under older rules must keep working.
  password: z.string().min(1).max(1024),
});

// The selection token is a JWT (longer than the opaque tokens).
export const selectTenantSchema = z.object({
  selectionToken: z.string().min(20).max(1000),
  tenantId: z.uuid(),
});
export const switchTenantSchema = z.object({ tenantId: z.uuid() });
export const verifyEmailSchema = z.object({ token });
export const emailOnlySchema = z.object({ email });
export const resetPasswordSchema = z.object({ token, password: newPassword });

export type SignupDto = z.infer<typeof signupSchema>;
export type LoginDto = z.infer<typeof loginSchema>;
export type SelectTenantDto = z.infer<typeof selectTenantSchema>;
export type SwitchTenantDto = z.infer<typeof switchTenantSchema>;
export type VerifyEmailDto = z.infer<typeof verifyEmailSchema>;
export type EmailOnlyDto = z.infer<typeof emailOnlySchema>;
export type ResetPasswordDto = z.infer<typeof resetPasswordSchema>;
