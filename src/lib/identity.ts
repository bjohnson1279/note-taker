import { FastifyInstance, FastifyRequest, FastifyReply } from 'fastify';
import fp from 'fastify-plugin';
import { findSession } from './sessions.js';

// ── Identity Layer ───────────────────────────────────────────────────
// Works out who is calling from the session token they got at login, and sets
// request.callerId. What the caller may do is decided in the route handlers.

declare module 'fastify' {
  interface FastifyRequest {
    callerId: string;
    sessionId: string;
  }
}

/**
 * Routes that do NOT require a session. Everything else does.
 * Matched against the route's own pattern, not the raw URL.
 */
const PUBLIC_ROUTES: Array<{ method: string; pattern: RegExp }> = [
  { method: 'GET', pattern: /^\/health(\/.*)?$/ },
  { method: 'GET', pattern: /^\/docs(\/.*)?$/ },
  { method: 'POST', pattern: /^\/users$/ },
  { method: 'POST', pattern: /^\/auth\/login$/ },
];

export function isPublicRoute(method: string, url: string | undefined): boolean {
  if (method === 'OPTIONS') {
    return true;
  }
  return url !== undefined && PUBLIC_ROUTES.some((r) => r.method === method && r.pattern.test(url));
}

/**
 * Register the identity hook on the Fastify instance.
 * Adds a preHandler that:
 *  1. Skips public routes
 *  2. Requires a live session token on all other routes
 *  3. Decorates request.callerId for downstream handlers
 */
async function identityPluginFn(app: FastifyInstance) {
  // Decorate the request so TypeScript knows about these
  app.decorateRequest('callerId', '');
  app.decorateRequest('sessionId', '');

  app.addHook('preHandler', async (request: FastifyRequest, reply: FastifyReply) => {
    if (isPublicRoute(request.method, request.routeOptions.url)) {
      return;
    }

    const token = /^Bearer (\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const session = token ? await findSession(token) : null;
    if (!session) {
      return reply.code(401).header('WWW-Authenticate', 'Bearer').send({
        error: 'Unauthorized',
        message: 'Log in with POST /auth/login and send the token as "Authorization: Bearer <token>".',
      });
    }

    request.callerId = session.userId;
    request.sessionId = session.id;
  });
}

export const identityPlugin = fp(identityPluginFn, {
  name: 'identityPlugin',
});
