import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { buildServer } from '../src/app.js';
import { FastifyInstance } from 'fastify';

interface Parameter {
  name: string;
  in: string;
  required?: boolean;
  description?: string;
  schema: Record<string, unknown>;
}

describe('API documentation', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  const getSpec = async () => (await app.inject({ method: 'GET', url: '/docs/json' })).json();

  it('GET /docs/yaml should return the spec as YAML', async () => {
    const res = await app.inject({ method: 'GET', url: '/docs/yaml' });

    expect(res.statusCode).toBe(200);
    expect(res.body).toMatch(/^openapi: /);
    expect(res.body).toContain('/notes/{id}:');
  });

  it('should describe request bodies as JSON Schema', async () => {
    const spec = await getSpec();

    const body = spec.paths['/users'].post.requestBody.content['application/json'].schema;
    expect(body).toMatchObject({
      type: 'object',
      properties: {
        email: { type: 'string', format: 'email' },
        name: { type: 'string', minLength: 1, maxLength: 100 },
        password: { type: 'string', minLength: 12, maxLength: 128 },
      },
      required: ['email', 'name', 'password'],
    });
  });

  it('should show which routes need a session token', async () => {
    const spec = await getSpec();

    expect(spec.components.securitySchemes.session).toMatchObject({ type: 'http', scheme: 'bearer' });
    expect(spec.security).toEqual([{ session: [] }]);

    const open = Object.entries<Record<string, { security?: unknown[] }>>(spec.paths).flatMap(
      ([path, methods]) =>
        Object.entries(methods)
          .filter(([, operation]) => operation.security?.length === 0)
          .map(([method]) => `${method.toUpperCase()} ${path}`),
    );
    expect(open.sort()).toEqual(['GET /health', 'GET /health/ready', 'POST /auth/login', 'POST /users']);
  });

  it('should not mark body fields with defaults as required', async () => {
    const spec = await getSpec();

    const body = spec.paths['/notes'].post.requestBody.content['application/json'].schema;
    expect(body.required.sort()).toEqual(['authorId', 'title']);
  });

  it('should list path and query parameters by name', async () => {
    const spec = await getSpec();

    const path: Parameter[] = spec.paths['/teams/{id}/members/{userId}'].delete.parameters;
    expect(path.map((p) => [p.name, p.in, p.required])).toEqual([
      ['id', 'path', true],
      ['userId', 'path', true],
    ]);

    const query: Parameter[] = spec.paths['/notes'].get.parameters;
    expect(query.map((p) => p.name).sort()).toEqual(['authorId', 'cursor', 'limit', 'q', 'tag', 'teamId']);
    expect(query.every((p) => p.in === 'query' && !p.required)).toBe(true);
    expect(query.find((p) => p.name === 'limit')?.schema).toMatchObject({ type: 'integer', minimum: 1, maximum: 100, default: 20 });
  });
});
