import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { buildServer } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { FastifyInstance } from 'fastify';
import { signIn } from './support/signIn.js';

describe('Users API', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildServer();
    await app.ready();
  });

  beforeEach(async () => {
    await prisma.noteRevision.deleteMany();
    await prisma.note.deleteMany();
    await prisma.teamMember.deleteMany();
    await prisma.team.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  // ── POST /users (public) ───────────────────

  it('should create a new user (201)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/users',
      payload: { email: 'alice@example.com', name: 'Alice', password: 'a long enough password' },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.email).toBe('alice@example.com');
    expect(body.name).toBe('Alice');
    expect(body.id).toBeDefined();
  });

  it('should reject a duplicate email (409)', async () => {
    await prisma.user.create({ data: { email: 'dup@example.com', name: 'First' } });

    const res = await app.inject({
      method: 'POST',
      url: '/users',
      payload: { email: 'dup@example.com', name: 'Second', password: 'a long enough password' },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('Conflict');
  });

  it('should reject an invalid email (400)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/users',
      payload: { email: 'not-an-email', name: 'Bad', password: 'a long enough password' },
    });

    expect(res.statusCode).toBe(400);
  });

  // ── GET /users ────────────────────

  it('should list all users', async () => {
    await prisma.user.createMany({
      data: [
        { email: 'a@test.com', name: 'A' },
        { email: 'b@test.com', name: 'B' },
      ],
    });

    const caller = await prisma.user.findFirstOrThrow();
    const res = await app.inject({ method: 'GET', url: '/users', headers: await signIn(caller.id) });

    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(2);
  });

  it('should not show names and emails without a session (401)', async () => {
    const user = await prisma.user.create({ data: { email: 'private@test.com', name: 'Private' } });

    for (const url of ['/users', `/users/${user.id}`]) {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(401);
      expect(res.body, url).not.toContain('private@test.com');
    }
  });

  it('should never include password hashes', async () => {
    const user = await prisma.user.create({
      data: { email: 'h@test.com', name: 'H', credential: { create: { passwordHash: 'secret-hash' } } },
    });
    const team = await prisma.team.create({ data: { name: 'Hash Team' } });
    await prisma.teamMember.create({ data: { teamId: team.id, userId: user.id } });
    const headers = await signIn(user.id);

    for (const url of ['/users', `/users/${user.id}`, `/teams/${team.id}`]) {
      const res = await app.inject({ method: 'GET', url, headers });
      expect(res.statusCode, url).toBe(200);
      expect(res.body, url).not.toMatch(/secret-hash|credential|tokenHash/);
    }
  });

  // ── GET /users/:id ────────────────

  it('should return a user with their team memberships', async () => {
    const user = await prisma.user.create({ data: { email: 'solo@test.com', name: 'Solo' } });
    const team = await prisma.team.create({ data: { name: 'Alpha Squad' } });
    await prisma.teamMember.create({ data: { teamId: team.id, userId: user.id } });

    const res = await app.inject({
      method: 'GET',
      url: `/users/${user.id}`,
      headers: await signIn(user.id),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.email).toBe('solo@test.com');
    expect(body.teams).toHaveLength(1);
    expect(body.teams[0].team.name).toBe('Alpha Squad');
  });

  it('should return 404 for an unknown user', async () => {
    const caller = await prisma.user.create({ data: { email: 'c@test.com', name: 'C' } });
    const res = await app.inject({
      method: 'GET',
      url: '/users/00000000-0000-0000-0000-000000000000',
      headers: await signIn(caller.id),
    });

    expect(res.statusCode).toBe(404);
  });
});
