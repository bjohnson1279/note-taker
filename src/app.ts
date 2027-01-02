import Fastify from 'fastify';
import { randomUUID } from 'node:crypto';
import { jsonSchemaTransform, serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import fastifySwagger from '@fastify/swagger';
import fastifySwaggerUi from '@fastify/swagger-ui';
import fastifyCors from '@fastify/cors';
import fastifyRateLimit from '@fastify/rate-limit';
import { prisma } from './lib/prisma.js';
import { setErrorResponses } from './lib/errors.js';
import { identityPlugin, isPublicRoute } from './lib/identity.js';
import { trustedProxies } from './lib/trustedProxies.js';
import { authRoutes } from './routes/auth.routes.js';
import { noteRoutes } from './routes/notes.routes.js';
import { userRoutes } from './routes/users.routes.js';
import { teamRoutes } from './routes/teams.routes.js';

/**
 * Application factory — separated from the startup entry point so that
 * tests can import `buildServer()` without triggering the listen() side-effect.
 */
export async function buildServer() {
  const app = Fastify({
    logger: process.env.NODE_ENV === 'test' ? false : true,
    // Behind a proxy, this is what gives each visitor their own rate limits
    trustProxy: trustedProxies(process.env.TRUST_PROXY),
    // Adopt incoming X-Request-Id from API gateways / service mesh or generate a cryptographically strong UUID
    genReqId: (req) => {
      const incomingId = req.headers['x-request-id'];
      if (typeof incomingId === 'string' && incomingId.length > 0) {
        return incomingId;
      }
      return randomUUID();
    },
  });

  // ── Distributed Tracing & Correlation ───────────────────────────────
  // Echo the request correlation ID back on all HTTP responses for end-to-end observability
  app.addHook('onSend', async (request, reply) => {
    reply.header('X-Request-Id', request.id);
  });

  // ── Validation & Serialization ──────────────────────────────────────
  // Zod schemas drive both runtime validation AND automatic Swagger docs
  // from a single source of truth — no separate OpenAPI YAML to maintain.
  app.setValidatorCompiler(validatorCompiler);
  app.setSerializerCompiler(serializerCompiler);
  setErrorResponses(app);

  // ── Security & Hardening ────────────────────────────────────────────
  // 1. CORS: Enable Cross-Origin Resource Sharing for web & client consumers
  await app.register(fastifyCors, {
    origin: true,
    methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
    exposedHeaders: ['X-Request-Id'],
  });

  // 2. Rate Limiting: Mitigate brute-force & volumetric DoS attacks
  // Relaxed in test suite to avoid throttling automated injectors
  await app.register(fastifyRateLimit, {
    max: process.env.NODE_ENV === 'test' ? 10_000 : 100,
    timeWindow: '1 minute',
  });

  // ── API Documentation ───────────────────────────────────────────────
  await app.register(fastifySwagger, {
    openapi: {
      info: {
        title: 'Team Notes Service API',
        description: 'A collaborative note-taking REST API with team-based access control and optimistic concurrency',
        version: '1.0.0',
      },
      components: {
        securitySchemes: {
          session: {
            type: 'http',
            scheme: 'bearer',
            description: 'The token returned by POST /auth/login',
          },
        },
      },
      security: [{ session: [] }],
    },
    // Without this the Zod objects themselves end up in the docs, not JSON Schema
    transform: (input) => {
      const { schema, url } = jsonSchemaTransform(input);
      const method = String(input.route.method);
      return { schema: isPublicRoute(method, url) ? { ...schema, security: [] } : schema, url };
    },
  });

  await app.register(fastifySwaggerUi, {
    routePrefix: '/docs',
  });

  // ── Cloud-Native Health Probes ──────────────────────────────────────
  // Liveness probe: verifies process execution and event loop health
  app.get('/health', {
    schema: { description: 'Liveness probe (process health)', tags: ['System'] },
  }, async () => ({
    status: 'ok',
    timestamp: new Date().toISOString(),
  }));

  // Readiness probe: verifies downstream database dependency reachability
  app.get('/health/ready', {
    schema: {
      description: 'Readiness probe verifying database connectivity',
      tags: ['System'],
    },
  }, async (request, reply) => {
    try {
      await prisma.$queryRaw`SELECT 1`;
      return {
        status: 'ready',
        database: 'connected',
        timestamp: new Date().toISOString(),
      };
    } catch (error) {
      request.log.error(error);
      return reply.code(503).send({
        status: 'not_ready',
        database: 'disconnected',
        timestamp: new Date().toISOString(),
      });
    }
  });

  // ── Identity (session token) ────────────────────────────────────────
  await app.register(identityPlugin);

  // ── Domain Routes ───────────────────────────────────────────────────
  await app.register(authRoutes);
  await app.register(userRoutes);
  await app.register(teamRoutes);
  await app.register(noteRoutes);

  return app;
}
