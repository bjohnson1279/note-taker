import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import fp from 'fastify-plugin';
import { prisma } from './prisma.js';

// ── Stub Identity Layer ──────────────────────────────────────────────
// Extracts the caller's identity from the X-User-Id header.
// This is a lightweight stub that replaces a full JWT/session auth layer,
// enabling authorization (who may access what) without authentication
// infrastructure (login, token issuance, refresh, etc.).
//
// In production, a Fastify preHandler hook or plugin would extract the
// user ID from a verified JWT and populate request.callerId the same way.

declare module 'fastify' {
  interface FastifyRequest {
    callerId: string;
  }
}

/**
 * Routes that do NOT require a caller identity.
 * Health probes, docs, and user registration are open.
 */
const PUBLIC_ROUTES: Array<{ method: string; pattern: RegExp }> = [
  { method: 'GET', pattern: /^\/health(\/.*)?$/ },
  { method: 'GET', pattern: /^\/docs(\/.*)?$/ },
  { method: 'POST', pattern: /^\/users$/ },
  { method: 'GET', pattern: /^\/users(\/.*)?$/ },
];

function isPublicRoute(method: string, url: string): boolean {
  if (method === 'OPTIONS') {
    return true;
  }
  return PUBLIC_ROUTES.some(
    (r) => r.method === method && r.pattern.test(url),
  );
}

/**
 * Register the identity hook on the Fastify instance.
 * Adds a preHandler that:
 *  1. Skips public routes
 *  2. Requires X-User-Id header on all other routes
 *  3. Validates the user exists in the database
 *  4. Decorates request.callerId for downstream handlers
 */
async function identityPluginFn(app: FastifyInstance) {
  // Decorate the request with callerId so TypeScript knows about it
  app.decorateRequest('callerId', '');

  app.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    // Strip querystring for route matching
    const urlPath = request.url.split('?')[0];

    if (isPublicRoute(request.method, urlPath)) {
      return;
    }

    const userId = request.headers['x-user-id'];
    if (!userId || typeof userId !== 'string') {
      return reply.code(401).send({
        error: 'Unauthorized',
        message: 'Missing required X-User-Id header. Provide a valid user UUID.',
      });
    }

    // Validate the user exists
    const user = await prisma.user.findUnique({ where: { id: userId } });
    if (!user) {
      return reply.code(401).send({
        error: 'Unauthorized',
        message: `User with id "${userId}" not found.`,
      });
    }

    request.callerId = userId;
  });
}

export const identityPlugin = fp(identityPluginFn, {
  name: 'identityPlugin',
});
