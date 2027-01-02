import { z } from 'zod';

// ── Request Schemas ───────────────────────────────────────────────────

/** Larger than any valid sign-up or login, and small enough to be cheap to refuse. */
export const CREDENTIALS_BODY_LIMIT = 16 * 1024;

/**
 * Emails are compared in lower case, so one address is one account.
 * 254 characters is the longest address that can receive mail.
 */
export const Email = z
  .string()
  .max(254, 'Email must be at most 254 characters')
  .email('Must be a valid email address')
  .toLowerCase();

export const NewPassword = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters');

export const LoginBody = z.object({
  email: Email,
  // Only a size limit here: the rules for new passwords don't matter at login
  password: z.string().min(1, 'Password is required').max(128),
});

export const ChangePasswordBody = z.object({
  currentPassword: z.string().min(1, 'Current password is required').max(128),
  newPassword: NewPassword,
});
