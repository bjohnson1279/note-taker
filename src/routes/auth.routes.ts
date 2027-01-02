import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { CREDENTIALS_BODY_LIMIT, LoginBody } from '../schemas/auth.schemas.js';
import { verifyPassword } from '../lib/password.js';
import { createSession, endSession } from '../lib/sessions.js';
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
    const valid = await verifyPassword(password, user?.credential?.passwordHash);
    if (!user || !valid) {
      // The same answer for every cause, so it doesn't reveal which emails exist
      request.log.warn({ userId: user?.id }, 'Login failed');
      return reply.code(401).send({
        error: 'Unauthorized',
        message: 'Wrong email or password.',
      });
    }

    const { token, expiresAt } = await createSession(user.id);
    request.log.info({ userId: user.id }, 'Login succeeded');
    return reply.header('Cache-Control', 'no-store').send({ token, userId: user.id, expiresAt });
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
}
