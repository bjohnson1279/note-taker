import { z } from 'zod';
import { Email, NewPassword } from './auth.schemas.js';

// ── Request Schemas ───────────────────────────────────────────────────

export const CreateUserBody = z.object({
  email: Email,
  name: z.string().min(1, 'Name is required').max(100),
  password: NewPassword,
});

export const UserParams = z.object({
  id: z.string().uuid('User ID must be a valid UUID'),
});

