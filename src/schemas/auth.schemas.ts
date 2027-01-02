import { z } from 'zod';

// ── Request Schemas ───────────────────────────────────────────────────

/** Emails are compared in lower case, so one address is one account. */
export const Email = z.string().email('Must be a valid email address').toLowerCase();

export const NewPassword = z
  .string()
  .min(12, 'Password must be at least 12 characters')
  .max(128, 'Password must be at most 128 characters');

export const LoginBody = z.object({
  email: Email,
  // Only a size limit here: the rules for new passwords don't matter at login
  password: z.string().min(1, 'Password is required').max(128),
});
