import { FastifyInstance } from 'fastify';
import { Prisma } from '@prisma/client';

/**
 * Log unexpected errors and send a general answer instead of their message,
 * which can describe the database. Must be set before the routes are added.
 */
export function setErrorResponses(app: FastifyInstance) {
  app.setErrorHandler((error: Error & { statusCode?: number }, request, reply) => {
    // Two requests created the same thing at once, and this one came second
    if (error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002') {
      request.log.warn({ err: error }, 'Unique constraint conflict');
      return reply.code(409).send({ error: 'Conflict', message: 'This already exists.' });
    }

    // Errors about the request itself (such as failed validation) are meant for the caller
    if (error.statusCode !== undefined && error.statusCode >= 400 && error.statusCode < 500) {
      return reply.send(error);
    }

    request.log.error({ err: error }, 'Unexpected error');
    return reply.code(500).send({
      error: 'Internal Server Error',
      message: 'Something went wrong. Please try again.',
    });
  });
}
