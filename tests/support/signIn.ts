import { createSession } from '../../src/lib/sessions.js';

/** Start a session for a user, skipping the (deliberately slow) password check. */
export async function signIn(userId: string) {
  const { token } = await createSession(userId);
  return { authorization: `Bearer ${token}` };
}
