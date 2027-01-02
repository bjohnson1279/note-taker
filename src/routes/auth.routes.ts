import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { ChangePasswordBody, CREDENTIALS_BODY_LIMIT, LoginBody } from '../schemas/auth.schemas.js';
import { hashPassword, verifyPassword } from '../lib/password.js';
import {
  createSessionForPassword,
  endAllSessions,
  endSession,
  replacePassword,
} from '../lib/sessions.js';
import { prisma } from '../lib/prisma.js';

export async function authRoutes(app: FastifyInstance) {
  const server = app.withTypeProvider<ZodTypeProvider>();

  // Limit guesses per account as well as per IP, since an attacker can use many IPs.
  // Every attempt counts up front, so a burst of parallel guesses can't slip through.
  const countAttempt = app.createRateLimit({
    max: 10,
    timeWindow: '15 minutes',
    keyGenerator: (request) => `login:${(request.body as { email: string }).email}`,
  });

  // Separate from logins, so locking someone out of one doesn't lock them out of the other
  const countPasswordChange = app.createRateLimit({
    max: 10,
    timeWindow: '15 minutes',
    keyGenerator: (request) => `password:${request.callerId}`,
  });

  // ── LOG IN ──────────────────────────────────────────────────────────
  server.post('/auth/login', {
    bodyLimit: CREDENTIALS_BODY_LIMIT,
    // Each attempt is deliberately expensive to check, so allow fewer per IP too
    config: { rateLimit: { max: process.env.NODE_ENV === 'test' ? 10_000 : 20 } },
    schema: {
      body: LoginBody,
      description:
        'Log in with an email and password. Send the returned token on other requests ' +
        'as `Authorization: Bearer <token>`.',
      tags: ['Auth'],
    },
  }, async (request, reply) => {
    const { email, password } = request.body;

    const attempts = await countAttempt(request);
    if (!attempts.isAllowed && attempts.isExceeded) {
      request.log.warn('Login blocked: too many attempts for one account');
      return reply.code(429).header('Retry-After', attempts.ttlInSeconds).send({
        error: 'Too Many Requests',
        message: 'Too many login attempts for this account. Try again later.',
      });
    }

    const user = await prisma.user.findUnique({ where: { email }, include: { credential: true } });
    const passwordHash = user?.credential?.passwordHash;
    const valid = await verifyPassword(password, passwordHash);
    const session =
      user && passwordHash && valid ? await createSessionForPassword(user.id, passwordHash) : null;
    if (!user || !session) {
      // The same answer for every cause, so it doesn't reveal which emails exist
      request.log.warn({ userId: user?.id }, 'Login failed');
      return reply.code(401).send({
        error: 'Unauthorized',
        message: 'Wrong email or password.',
      });
    }

    request.log.info({ userId: user.id }, 'Login succeeded');
    return reply.header('Cache-Control', 'no-store').send({ ...session, userId: user.id });
  });

  // ── LOG OUT ─────────────────────────────────────────────────────────
  server.post('/auth/logout', {
    schema: {
      description: 'End the current session. Its token stops working at once.',
      tags: ['Auth'],
    },
  }, async (request, reply) => {
    await endSession(request.sessionId);
    request.log.info({ userId: request.callerId }, 'Logged out');
    return reply.code(204).send();
  });

  // ── LOG OUT EVERYWHERE ──────────────────────────────────────────────
  server.post('/auth/logout-all', {
    schema: {
      description: 'End all of your sessions, including this one. Their tokens stop working at once.',
      tags: ['Auth'],
    },
  }, async (request, reply) => {
    await endAllSessions(request.callerId);
    request.log.info({ userId: request.callerId }, 'Logged out everywhere');
    return reply.code(204).send();
  });

  // ── CHANGE PASSWORD ─────────────────────────────────────────────────
  server.post('/auth/password', {
    bodyLimit: CREDENTIALS_BODY_LIMIT,
    schema: {
      body: ChangePasswordBody,
      description:
        'Change your password. This ends all of your sessions, including this one, ' +
        'and returns a new token to use from now on.',
      tags: ['Auth'],
    },
  }, async (request, reply) => {
    const { currentPassword, newPassword } = request.body;
    const userId = request.callerId;

    if (newPassword === currentPassword) {
      return reply.code(400).send({
        error: 'Bad Request',
        message: 'The new password must be different from the current one.',
      });
    }

    const attempts = await countPasswordChange(request);
    if (!attempts.isAllowed && attempts.isExceeded) {
      request.log.warn({ userId }, 'Password change blocked: too many attempts');
      return reply.code(429).header('Retry-After', attempts.ttlInSeconds).send({
        error: 'Too Many Requests',
        message: 'Too many attempts to change this password. Try again later.',
      });
    }

    // A token alone isn't enough: whoever stole one could otherwise take over the account
    const credential = await prisma.credential.findUnique({ where: { userId } });
    const valid = await verifyPassword(currentPassword, credential?.passwordHash);
    const session =
      credential && valid
        ? await replacePassword(userId, credential.passwordHash, await hashPassword(newPassword))
        : null;
    if (!session) {
      request.log.warn({ userId }, 'Password change failed');
      return reply.code(403).send({
        error: 'Forbidden',
        message: 'The current password is wrong.',
      });
    }

    request.log.info({ userId }, 'Password changed');
    return reply.header('Cache-Control', 'no-store').send({ ...session, userId });
  });
}
