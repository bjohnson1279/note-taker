import { FastifyInstance } from 'fastify';
import { ZodTypeProvider } from 'fastify-type-provider-zod';
import { CREDENTIALS_BODY_LIMIT } from '../schemas/auth.schemas.js';
import { CreateUserBody, UserParams, UserQuerystring } from '../schemas/user.schemas.js';
import { hashPassword } from '../lib/password.js';
import { prisma } from '../lib/prisma.js';

/** The caller, and everyone who shares a team with them. */
const visibleTo = (callerId: string) => ({
  OR: [
    { id: callerId },
    { teams: { some: { team: { members: { some: { userId: callerId } } } } } },
  ],
});

export async function userRoutes(app: FastifyInstance) {
  const server = app.withTypeProvider<ZodTypeProvider>();

  // Hashing a password is deliberately slow, so a flood of sign-ups would hold up logins
  const countSignUp = app.createRateLimit({ max: 10, timeWindow: '15 minutes' });

  // ── CREATE USER ─────────────────────────────────────────────────────
  server.post('/users', {
    bodyLimit: CREDENTIALS_BODY_LIMIT,
    schema: {
      body: CreateUserBody,
      description: 'Sign up as a new user. Then log in with POST /auth/login.',
      tags: ['Users'],
    },
  }, async (request, reply) => {
    const { email, name, password } = request.body;

    const signUps = await countSignUp(request);
    if (!signUps.isAllowed && signUps.isExceeded) {
      request.log.warn('Sign-up blocked: too many from one IP address');
      return reply.code(429).header('Retry-After', signUps.ttlInSeconds).send({
        error: 'Too Many Requests',
        message: 'Too many sign-ups from this address. Try again later.',
      });
    }

    // Guard: email uniqueness (Prisma would throw, but a clear 409 is friendlier)
    const existing = await prisma.user.findUnique({ where: { email } });
    if (existing) {
      return reply.code(409).send({
        error: 'Conflict',
        message: `A user with email "${email}" already exists.`,
      });
    }

    const passwordHash = await hashPassword(password);
    const user = await prisma.user.create({
      data: { email, name, credential: { create: { passwordHash } } },
    });
    return reply.code(201).send(user);
  });

  // ── LIST USERS ──────────────────────────────────────────────────────
  server.get('/users', {
    schema: {
      querystring: UserQuerystring,
      description:
        'List yourself and the people who share a team with you. ' +
        'Use ?email= to find anyone by their exact email, for example to add them to a team.',
      tags: ['Users'],
    },
  }, async (request) => {
    const { email } = request.query;
    return prisma.user.findMany({
      where: email ? { email } : visibleTo(request.callerId),
      orderBy: { createdAt: 'desc' },
    });
  });

  // ── GET USER BY ID ──────────────────────────────────────────────────
  server.get('/users/:id', {
    schema: {
      params: UserParams,
      description: 'Get yourself or a teammate by ID, including the teams you share',
      tags: ['Users'],
    },
  }, async (request, reply) => {
    const { id } = request.params;

    // A stranger gets the same answer as an unknown ID
    const user = await prisma.user.findFirst({
      where: { AND: [{ id }, visibleTo(request.callerId)] },
      include: {
        teams: {
          where: { team: { members: { some: { userId: request.callerId } } } },
          include: { team: { select: { id: true, name: true } } },
        },
      },
    });

    if (!user) {
      return reply.code(404).send({
        error: 'Not Found',
        message: `User with id "${id}" not found.`,
      });
    }

    return user;
  });
}

