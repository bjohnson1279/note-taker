import { createHash, randomBytes } from 'node:crypto';
import { prisma } from './prisma.js';

const MINUTE = 60 * 1000;
const DAY = 24 * 60 * MINUTE;
/** A session ends after this long unused... */
const IDLE_LIMIT = 7 * DAY;
/** ...and this long after login, however active it is. */
const ABSOLUTE_LIMIT = 30 * DAY;

// The token is 256 random bits, so a fast hash is enough: there is nothing to guess
const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');

/** Start a session. The token is returned once and only its hash is stored. */
export async function createSession(userId: string) {
  const token = randomBytes(32).toString('base64url');
  const now = new Date();
  const expiresAt = new Date(now.getTime() + ABSOLUTE_LIMIT);

  // Clear out this user's dead sessions, so they don't pile up
  await prisma.session.deleteMany({
    where: {
      userId,
      OR: [{ expiresAt: { lte: now } }, { lastUsedAt: { lte: new Date(now.getTime() - IDLE_LIMIT) } }],
    },
  });
  await prisma.session.create({
    data: { tokenHash: hashToken(token), userId, createdAt: now, lastUsedAt: now, expiresAt },
  });
  return { token, expiresAt };
}

/** Find the live session for a token, and note that it was used. */
export async function findSession(token: string): Promise<{ id: string; userId: string } | null> {
  const session = await prisma.session.findUnique({ where: { tokenHash: hashToken(token) } });
  if (!session) return null;

  const now = Date.now();
  const idleFor = now - session.lastUsedAt.getTime();
  if (session.expiresAt.getTime() <= now || idleFor >= IDLE_LIMIT) {
    await endSession(session.id);
    return null;
  }

  // Once a minute is precise enough, and saves a write on every request
  if (idleFor >= MINUTE) {
    await prisma.session.updateMany({ where: { id: session.id }, data: { lastUsedAt: new Date(now) } });
  }
  return { id: session.id, userId: session.userId };
}

/** End a session. Its token stops working at once. */
export async function endSession(id: string): Promise<void> {
  await prisma.session.deleteMany({ where: { id } });
}
