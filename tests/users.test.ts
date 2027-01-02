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

  /** Alice and Bob share one team, Bob and Carol another. Dave is in none. */
  const createPeople = async () => {
    const [alice, bob, carol, dave] = await Promise.all(
      ['alice', 'bob', 'carol', 'dave'].map((name) =>
        prisma.user.create({ data: { email: `${name}@test.com`, name } }),
      ),
    );
    const [ab, bc] = await Promise.all(
      ['AB', 'BC'].map((name) => prisma.team.create({ data: { name } })),
    );
    await prisma.teamMember.createMany({
      data: [
        { teamId: ab.id, userId: alice.id },
        { teamId: ab.id, userId: bob.id },
        { teamId: bc.id, userId: bob.id, role: 'ADMIN' },
        { teamId: bc.id, userId: carol.id },
      ],
    });
    return { alice, bob, carol, dave };
  };

  const getAs = async (userId: string, url: string) =>
    app.inject({ method: 'GET', url, headers: await signIn(userId) });

  const emails = (res: { json: () => { email: string }[] }) => res.json().map((u) => u.email).sort();

  it('should list only the caller and people who share a team with them', async () => {
    const { alice, bob, dave } = await createPeople();

    expect(emails(await getAs(alice.id, '/users'))).toEqual(['alice@test.com', 'bob@test.com']);
    expect(emails(await getAs(bob.id, '/users'))).toEqual(['alice@test.com', 'bob@test.com', 'carol@test.com']);
    expect(emails(await getAs(dave.id, '/users'))).toEqual(['dave@test.com']);
  });

  it('should find anyone by their exact email, so they can be added to a team', async () => {
    const { alice, dave } = await createPeople();

    const res = await getAs(alice.id, '/users?email=DAVE@test.com');

    expect(res.statusCode).toBe(200);
    expect(res.json()).toHaveLength(1);
    expect(res.json()[0].id).toBe(dave.id);
    expect((await getAs(alice.id, '/users?email=nobody@test.com')).json()).toEqual([]);
    expect((await getAs(alice.id, '/users?email=dave')).statusCode).toBe(400);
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

  it('should show a teammate, but only the teams they share with the caller', async () => {
    const { alice, bob } = await createPeople();

    const res = await getAs(alice.id, `/users/${bob.id}`);

    expect(res.statusCode).toBe(200);
    expect(res.json().teams.map((t: { team: { name: string } }) => t.team.name)).toEqual(['AB']);
  });

  it('should answer for a stranger as if they did not exist (404)', async () => {
    const { alice, carol } = await createPeople();

    const res = await getAs(alice.id, `/users/${carol.id}`);

    expect(res.statusCode).toBe(404);
    expect(res.body).not.toContain('carol');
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
