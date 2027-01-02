import { z } from 'zod';
import { Email, NewPassword } from './auth.schemas.js';
import { text } from './text.js';

// ── Request Schemas ───────────────────────────────────────────────────

export const CreateUserBody = z.object({
  email: Email,
  name: text().min(1, 'Name is required').max(100),
  password: NewPassword,
});

export const UserQuerystring = z.object({
  email: Email.optional().describe('Find one user by their exact email address'),
});

export const UserParams = z.object({
  id: z.string().uuid('User ID must be a valid UUID'),
});

