import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildServer } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { signIn } from './support/signIn.js';

describe('Error responses', () => {
  let app: FastifyInstance;
  let userId: string;
  let headers: { authorization: string };

  beforeAll(async () => {
    app = await buildServer();
    // Under /health, so it needs no session
    app.get('/health/broken', async () => {
      throw new Error('secret database detail');
    });
    await app.ready();
  });

  beforeEach(async () => {
    await prisma.team.deleteMany();
    await prisma.user.deleteMany();
    userId = (await prisma.user.create({ data: { email: 'err@test.com', name: 'Err' } })).id;
    headers = await signIn(userId);
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  it('should not reveal the cause of an unexpected error (500)', async () => {
    const res = await app.inject({ method: 'GET', url: '/health/broken' });

    expect(res.statusCode).toBe(500);
    expect(res.json()).toEqual({
      error: 'Internal Server Error',
      message: 'Something went wrong. Please try again.',
    });
  });

  it('should still explain what is wrong with an invalid request (400)', async () => {
    const res = await app.inject({ method: 'POST', url: '/teams', headers, payload: { name: '' } });

    expect(res.statusCode).toBe(400);
    expect(res.json().message).toContain('Team name is required');
  });

  it('should answer a conflict when two requests create the same thing at once (409)', async () => {
    const create = () => app.inject({ method: 'POST', url: '/teams', headers, payload: { name: 'Same' } });
    const results = await Promise.all([create(), create(), create()]);

    expect(results.map((res) => res.statusCode).sort()).toEqual([201, 409, 409]);
    for (const res of results) expect(res.body).not.toMatch(/prisma|constraint/i);
  });

  it('should reject null characters, which PostgreSQL cannot store (400)', async () => {
    const bad = 'a\u0000b';
    const note = { title: 'T', authorId: userId };
    const requests = [
      { method: 'POST', url: '/users', payload: { email: 'n@test.com', name: bad, password: 'long enough password' } },
      { method: 'POST', url: '/teams', payload: { name: bad } },
      { method: 'POST', url: '/teams', payload: { name: 'ok', description: bad } },
      { method: 'POST', url: '/notes', payload: { ...note, title: bad } },
      { method: 'POST', url: '/notes', payload: { ...note, content: bad } },
      { method: 'POST', url: '/notes', payload: { ...note, tags: [bad] } },
      { method: 'PUT', url: `/notes/${userId}`, payload: { version: 1, title: bad } },
      { method: 'PUT', url: `/notes/${userId}`, payload: { version: 1, content: bad } },
      { method: 'PUT', url: `/notes/${userId}`, payload: { version: 1, tags: [bad] } },
      { method: 'GET', url: '/notes?q=a%00b' },
      { method: 'GET', url: '/notes?tag=a%00b' },
    ] as const;

    for (const request of requests) {
      const res = await app.inject({ ...request, headers });
      expect(res.statusCode, JSON.stringify(request)).toBe(400);
    }
  });
});
