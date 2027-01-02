import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { buildServer } from '../src/app';
import { prisma } from '../src/lib/prisma';
import { FastifyInstance } from 'fastify';
import { signIn } from './support/signIn.js';

describe('Teams API', () => {
  let app: FastifyInstance;
  let adminId: string;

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

    // Create a user to act as caller/admin
    const admin = await prisma.user.create({
      data: { email: 'admin@example.com', name: 'Admin User' },
    });
    adminId = admin.id;
  });

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  // ── POST /teams ─────────────────────────────────────────────────────

  it('should create a new team and auto-add creator as ADMIN (201)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/teams',
      headers: await signIn(adminId),
      payload: { name: 'Backend Crew', description: 'Builds APIs' },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.name).toBe('Backend Crew');
    expect(body.description).toBe('Builds APIs');

    // Verify the creator was added as ADMIN
    const membership = await prisma.teamMember.findUnique({
      where: { teamId_userId: { teamId: body.id, userId: adminId } },
    });
    expect(membership).not.toBeNull();
    expect(membership!.role).toBe('ADMIN');
  });

  it('should reject a duplicate team name (409)', async () => {
    await prisma.team.create({ data: { name: 'Unique Name' } });

    const res = await app.inject({
      method: 'POST',
      url: '/teams',
      headers: await signIn(adminId),
      payload: { name: 'Unique Name' },
    });

    expect(res.statusCode).toBe(409);
  });

  it('should return 401 without a session', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/teams',
      payload: { name: 'No Auth Team' },
    });

    expect(res.statusCode).toBe(401);
  });

  // ── GET /teams ──────────────────────────────────────────────────────

  it('should list teams with member and note counts', async () => {
    const team = await prisma.team.create({ data: { name: 'Counted' } });
    await prisma.teamMember.create({ data: { teamId: team.id, userId: adminId } });

    const res = await app.inject({
      method: 'GET',
      url: '/teams',
      headers: await signIn(adminId),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body[0]._count.members).toBe(1);
    expect(body[0]._count.notes).toBe(0);
  });

  // ── GET /teams/:id ──────────────────────────────────────────────────

  it('should return team details with members', async () => {
    const team = await prisma.team.create({ data: { name: 'Detail' } });
    await prisma.teamMember.create({ data: { teamId: team.id, userId: adminId } });

    const res = await app.inject({
      method: 'GET',
      url: `/teams/${team.id}`,
      headers: await signIn(adminId),
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.members).toHaveLength(1);
    expect(body.members[0].user.email).toBe('admin@example.com');
  });

  it('should hide team details, including member emails, from non-members (403)', async () => {
    const team = await prisma.team.create({ data: { name: 'Private' } });
    const member = await prisma.user.create({ data: { email: 'hidden@test.com', name: 'Hidden' } });
    await prisma.teamMember.create({ data: { teamId: team.id, userId: member.id } });

    const res = await app.inject({
      method: 'GET',
      url: `/teams/${team.id}`,
      headers: await signIn(adminId),
    });

    expect(res.statusCode).toBe(403);
    expect(res.body).not.toContain('hidden@test.com');
  });

  it('should return 404 for an unknown team', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/teams/00000000-0000-0000-0000-000000000000',
      headers: await signIn(adminId),
    });

    expect(res.statusCode).toBe(404);
  });

  // ── POST /teams/:id/members ─────────────────────────────────────────

  it('should add a user to a team when caller is ADMIN (201)', async () => {
    const team = await prisma.team.create({ data: { name: 'Joinable' } });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: adminId, role: 'ADMIN' },
    });

    const user = await prisma.user.create({
      data: { email: 'join@test.com', name: 'Joiner' },
    });

    const res = await app.inject({
      method: 'POST',
      url: `/teams/${team.id}/members`,
      headers: await signIn(adminId),
      payload: { userId: user.id, role: 'MEMBER' },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().user.email).toBe('join@test.com');
  });

  it('should reject adding a member when caller is not ADMIN (403)', async () => {
    const team = await prisma.team.create({ data: { name: 'Restricted' } });
    const member = await prisma.user.create({
      data: { email: 'member@test.com', name: 'Member' },
    });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: member.id, role: 'MEMBER' },
    });

    const newUser = await prisma.user.create({
      data: { email: 'new@test.com', name: 'New' },
    });

    const res = await app.inject({
      method: 'POST',
      url: `/teams/${team.id}/members`,
      headers: await signIn(member.id),
      payload: { userId: newUser.id },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().message).toContain('ADMIN');
  });

  it('should reject adding a user who is already a member (409)', async () => {
    const team = await prisma.team.create({ data: { name: 'Full' } });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: adminId, role: 'ADMIN' },
    });

    const user = await prisma.user.create({
      data: { email: 'e@test.com', name: 'E' },
    });
    await prisma.teamMember.create({ data: { teamId: team.id, userId: user.id } });

    const res = await app.inject({
      method: 'POST',
      url: `/teams/${team.id}/members`,
      headers: await signIn(adminId),
      payload: { userId: user.id },
    });

    expect(res.statusCode).toBe(409);
  });

  it('should return 404 when the user does not exist', async () => {
    const team = await prisma.team.create({ data: { name: 'Ghost' } });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: adminId, role: 'ADMIN' },
    });

    const res = await app.inject({
      method: 'POST',
      url: `/teams/${team.id}/members`,
      headers: await signIn(adminId),
      payload: { userId: '00000000-0000-0000-0000-000000000000' },
    });

    expect(res.statusCode).toBe(404);
    expect(res.json().message).toContain('User');
  });

  // ── DELETE /teams/:id/members/:userId ───────────────────────────────

  it('should remove a member from a team when caller is ADMIN (204)', async () => {
    const team = await prisma.team.create({ data: { name: 'Shrinking' } });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: adminId, role: 'ADMIN' },
    });

    const user = await prisma.user.create({
      data: { email: 'f@test.com', name: 'F' },
    });
    await prisma.teamMember.create({ data: { teamId: team.id, userId: user.id } });

    const res = await app.inject({
      method: 'DELETE',
      url: `/teams/${team.id}/members/${user.id}`,
      headers: await signIn(adminId),
    });

    expect(res.statusCode).toBe(204);
  });

  it('should allow a user to remove themselves (204)', async () => {
    const team = await prisma.team.create({ data: { name: 'Self Remove' } });
    const member = await prisma.user.create({
      data: { email: 'selfremove@test.com', name: 'Self' },
    });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: member.id, role: 'MEMBER' },
    });

    const res = await app.inject({
      method: 'DELETE',
      url: `/teams/${team.id}/members/${member.id}`,
      headers: await signIn(member.id),
    });

    expect(res.statusCode).toBe(204);
  });

  it('should reject removing another member when caller is not ADMIN (403)', async () => {
    const team = await prisma.team.create({ data: { name: 'Protected' } });
    const member1 = await prisma.user.create({
      data: { email: 'member1@test.com', name: 'Member1' },
    });
    const member2 = await prisma.user.create({
      data: { email: 'member2@test.com', name: 'Member2' },
    });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: member1.id, role: 'MEMBER' },
    });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: member2.id, role: 'MEMBER' },
    });

    const res = await app.inject({
      method: 'DELETE',
      url: `/teams/${team.id}/members/${member2.id}`,
      headers: await signIn(member1.id),
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().message).toContain('ADMIN');
  });

  it('should return 404 when removing a non-member', async () => {
    const team = await prisma.team.create({ data: { name: 'Empty' } });
    await prisma.teamMember.create({
      data: { teamId: team.id, userId: adminId, role: 'ADMIN' },
    });

    const res = await app.inject({
      method: 'DELETE',
      url: `/teams/${team.id}/members/00000000-0000-0000-0000-000000000000`,
      headers: await signIn(adminId),
    });

    expect(res.statusCode).toBe(404);
  });
});
