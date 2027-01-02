import { z } from 'zod';

/** Any text that gets stored or searched. PostgreSQL can't hold null characters. */
export const text = () =>
  z.string().refine((value) => !value.includes('\0'), 'Must not contain null characters');
