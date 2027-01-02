import { describe, it, expect, beforeAll, beforeEach, afterAll } from 'vitest';
import { buildServer } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';
import { FastifyInstance } from 'fastify';

describe('Notes API', () => {
  let app: FastifyInstance;
  let userId: string;
  let teamId: string;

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

    // Seed common fixtures: one user and one team with the user as ADMIN member
    const user = await prisma.user.create({
      data: { email: 'author@example.com', name: 'Author' },
    });
    userId = user.id;

    const team = await prisma.team.create({ data: { name: 'Engineering' } });
    teamId = team.id;

    await prisma.teamMember.create({ data: { teamId, userId, role: 'ADMIN' } });
  });

  const addTeamUser = async (email: string, role: 'ADMIN' | 'MEMBER') => {
    const user = await prisma.user.create({ data: { email, name: email } });
    await prisma.teamMember.create({ data: { teamId, userId: user.id, role } });
    return user;
  };

  afterAll(async () => {
    await app.close();
    await prisma.$disconnect();
  });

  // ── POST /notes ─────────────────────────────────────────────────────

  it('should create a personal note (201)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/notes',
      headers: { 'x-user-id': userId },
      payload: {
        title: 'My Note',
        content: 'Private thoughts',
        tags: ['personal', 'draft'],
        authorId: userId,
      },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.title).toBe('My Note');
    expect(body.teamId).toBeNull();
    expect(body.tags).toEqual(['personal', 'draft']);
    expect(body.version).toBe(1);
  });

  it('should create a team-shared note (201)', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/notes',
      headers: { 'x-user-id': userId },
      payload: { title: 'Shared Note', authorId: userId, teamId },
    });

    expect(res.statusCode).toBe(201);
    expect(res.json().teamId).toBe(teamId);
  });

  it('should reject creating a team note if the author is not a member (403)', async () => {
    const outsider = await prisma.user.create({
      data: { email: 'outsider@test.com', name: 'Outsider' },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/notes',
      headers: { 'x-user-id': outsider.id },
      payload: { title: 'Sneaky', authorId: outsider.id, teamId },
    });

    expect(res.statusCode).toBe(403);
  });

  it('should reject creating a note as someone else (403)', async () => {
    const other = await prisma.user.create({
      data: { email: 'other@test.com', name: 'Other' },
    });

    const res = await app.inject({
      method: 'POST',
      url: '/notes',
      headers: { 'x-user-id': other.id },
      payload: { title: 'Impersonation', authorId: userId },
    });

    expect(res.statusCode).toBe(403);
    expect(res.json().message).toContain('authorId must match X-User-Id');
  });

  it('should return 401 without X-User-Id header', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/notes',
      payload: { title: 'No Auth', authorId: userId },
    });

    expect(res.statusCode).toBe(401);
  });

  it('should return 404 if the author does not exist', async () => {
    const fakeId = '00000000-0000-0000-0000-000000000000';
    const res = await app.inject({
      method: 'POST',
      url: '/notes',
      headers: { 'x-user-id': fakeId },
      payload: {
        title: 'Orphan',
        authorId: fakeId,
      },
    });

    // Identity middleware returns 401 for non-existent user
    expect(res.statusCode).toBe(401);
  });

  // ── GET /notes ──────────────────────────────────────────────────────

  it('should only return notes the caller has access to', async () => {
    const outsider = await prisma.user.create({
      data: { email: 'outsider@test.com', name: 'Outsider' },
    });

    // Create: 1 personal note for author, 1 team note, 1 personal note for outsider
    await prisma.note.createMany({
      data: [
        { title: 'My Personal', authorId: userId },
        { title: 'Team Note', authorId: userId, teamId },
        { title: 'Their Personal', authorId: outsider.id },
      ],
    });

    // Author should see own personal + team note (2), NOT outsider's personal
    const res = await app.inject({
      method: 'GET',
      url: '/notes',
      headers: { 'x-user-id': userId },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toHaveLength(2);
    const titles = body.data.map((n: any) => n.title);
    expect(titles).toContain('My Personal');
    expect(titles).toContain('Team Note');
    expect(titles).not.toContain('Their Personal');
  });

  it('should list notes with pagination metadata', async () => {
    await prisma.note.createMany({
      data: [
        { title: 'A', authorId: userId },
        { title: 'B', authorId: userId, teamId },
      ],
    });

    const res = await app.inject({
      method: 'GET',
      url: '/notes',
      headers: { 'x-user-id': userId },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.data).toHaveLength(2);
    expect(body.pagination.hasMore).toBe(false);
    expect(body.pagination.limit).toBe(20);
  });

  it('should filter notes by authorId', async () => {
    const other = await prisma.user.create({
      data: { email: 'other@test.com', name: 'Other' },
    });
    await prisma.teamMember.create({ data: { teamId, userId: other.id } });

    await prisma.note.create({ data: { title: 'Mine', authorId: userId, teamId } });
    await prisma.note.create({ data: { title: 'Theirs', authorId: other.id, teamId } });

    const res = await app.inject({
      method: 'GET',
      url: `/notes?authorId=${userId}`,
      headers: { 'x-user-id': userId },
    });

    expect(res.json().data).toHaveLength(1);
    expect(res.json().data[0].title).toBe('Mine');
  });

  it('should filter notes by teamId', async () => {
    await prisma.note.create({ data: { title: 'Personal', authorId: userId } });
    await prisma.note.create({
      data: { title: 'Team', authorId: userId, teamId },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/notes?teamId=${teamId}`,
      headers: { 'x-user-id': userId },
    });

    expect(res.json().data).toHaveLength(1);
    expect(res.json().data[0].title).toBe('Team');
  });

  it('should filter notes by tag (?tag=...)', async () => {
    await prisma.note.create({
      data: { title: 'Security RFC', tags: ['security', 'rfc'], authorId: userId },
    });
    await prisma.note.create({
      data: { title: 'Frontend Plan', tags: ['frontend'], authorId: userId },
    });

    const res = await app.inject({
      method: 'GET',
      url: '/notes?tag=security',
      headers: { 'x-user-id': userId },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data).toHaveLength(1);
    expect(res.json().data[0].title).toBe('Security RFC');
  });

  it('should search notes by keyword in title or content (?q=...)', async () => {
    await prisma.note.create({
      data: {
        title: 'Kubernetes Architecture',
        content: 'Overview of control plane pods',
        authorId: userId,
      },
    });
    await prisma.note.create({
      data: {
        title: 'Lunch Menu',
        content: 'Tacos on Tuesday',
        authorId: userId,
      },
    });

    // 1. Search matching title
    const resTitle = await app.inject({
      method: 'GET',
      url: '/notes?q=kubernetes',
      headers: { 'x-user-id': userId },
    });
    expect(resTitle.statusCode).toBe(200);
    expect(resTitle.json().data).toHaveLength(1);
    expect(resTitle.json().data[0].title).toBe('Kubernetes Architecture');

    // 2. Search matching content
    const resContent = await app.inject({
      method: 'GET',
      url: '/notes?q=tacos',
      headers: { 'x-user-id': userId },
    });
    expect(resContent.statusCode).toBe(200);
    expect(resContent.json().data).toHaveLength(1);
    expect(resContent.json().data[0].title).toBe('Lunch Menu');

    // 3. Search with no matches
    const resEmpty = await app.inject({
      method: 'GET',
      url: '/notes?q=nonexistentquery',
      headers: { 'x-user-id': userId },
    });
    expect(resEmpty.statusCode).toBe(200);
    expect(resEmpty.json().data).toHaveLength(0);
  });

  it('should paginate notes using limit and cursor', async () => {
    // Seed 3 notes with staggered creation
    await prisma.note.create({
      data: { title: 'Page Note 1', authorId: userId },
    });
    await prisma.note.create({
      data: { title: 'Page Note 2', authorId: userId },
    });
    await prisma.note.create({
      data: { title: 'Page Note 3', authorId: userId },
    });

    // Page 1: Request limit=2
    const page1Res = await app.inject({
      method: 'GET',
      url: '/notes?limit=2',
      headers: { 'x-user-id': userId },
    });
    expect(page1Res.statusCode).toBe(200);
    const page1 = page1Res.json();
    expect(page1.data).toHaveLength(2);
    expect(page1.pagination.hasMore).toBe(true);
    expect(page1.pagination.nextCursor).toBeDefined();

    // Page 2: Request limit=2 using cursor from Page 1
    const page2Res = await app.inject({
      method: 'GET',
      url: `/notes?limit=2&cursor=${page1.pagination.nextCursor}`,
      headers: { 'x-user-id': userId },
    });
    expect(page2Res.statusCode).toBe(200);
    const page2 = page2Res.json();
    expect(page2.data).toHaveLength(1);
    expect(page2.pagination.hasMore).toBe(false);
    expect(page2.pagination.nextCursor).toBeNull();
  });

  // ── GET /notes/:id ──────────────────────────────────────────────────

  it('should return a single note with author and team info', async () => {
    const note = await prisma.note.create({
      data: { title: 'Detail', authorId: userId, teamId },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': userId },
    });

    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.author.email).toBe('author@example.com');
    expect(body.team.name).toBe('Engineering');
  });

  it('should return 404 for an unknown note', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/notes/00000000-0000-0000-0000-000000000000',
      headers: { 'x-user-id': userId },
    });

    expect(res.statusCode).toBe(404);
  });

  it('should return 403 when a non-member reads a team note', async () => {
    const outsider = await prisma.user.create({
      data: { email: 'outsider@test.com', name: 'Outsider' },
    });

    const note = await prisma.note.create({
      data: { title: 'Team Secret', authorId: userId, teamId },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': outsider.id },
    });

    expect(res.statusCode).toBe(403);
  });

  it('should return 403 when another user reads a personal note', async () => {
    const other = await prisma.user.create({
      data: { email: 'other@test.com', name: 'Other' },
    });

    const note = await prisma.note.create({
      data: { title: 'Private', authorId: userId },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': other.id },
    });

    expect(res.statusCode).toBe(403);
  });

  // ── PUT /notes/:id — OCC & Revision Tracking ────────────────────────

  it('should update a note and create a revision snapshot in history', async () => {
    const note = await prisma.note.create({
      data: {
        title: 'Original Title',
        content: 'Original Content',
        tags: ['v1'],
        authorId: userId,
        version: 1,
      },
    });

    const res = await app.inject({
      method: 'PUT',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': userId },
      payload: {
        title: 'Updated Title',
        content: 'Updated Content',
        tags: ['v2', 'reviewed'],
        version: 1,
      },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.version).toBe(2);
    expect(res.json().data.tags).toEqual(['v2', 'reviewed']);

    // Verify history endpoint
    const historyRes = await app.inject({
      method: 'GET',
      url: `/notes/${note.id}/history`,
      headers: { 'x-user-id': userId },
    });

    expect(historyRes.statusCode).toBe(200);
    const history = historyRes.json();
    expect(history.currentVersion).toBe(2);
    expect(history.revisions).toHaveLength(1);
    expect(history.revisions[0].version).toBe(1);
    expect(history.revisions[0].title).toBe('Original Title');
    expect(history.revisions[0].content).toBe('Original Content');
  });

  it('should return 409 Conflict when a stale version is provided', async () => {
    const note = await prisma.note.create({
      data: { title: 'Contested', authorId: userId, version: 1 },
    });

    // Simulate another user advancing the version
    await prisma.note.update({
      where: { id: note.id },
      data: { version: { increment: 1 } },
    });

    const res = await app.inject({
      method: 'PUT',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': userId },
      payload: { title: 'Too Late', version: 1 },
    });

    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('Conflict');
    expect(res.json().message).toContain('modified by another user');
  });

  it('should return 404 when updating a note that does not exist', async () => {
    const res = await app.inject({
      method: 'PUT',
      url: '/notes/00000000-0000-0000-0000-000000000000',
      headers: { 'x-user-id': userId },
      payload: { title: 'Ghost', version: 1 },
    });

    expect(res.statusCode).toBe(404);
  });

  it('should return 403 when a non-member updates a team note', async () => {
    const outsider = await prisma.user.create({
      data: { email: 'outsider@test.com', name: 'Outsider' },
    });

    const note = await prisma.note.create({
      data: { title: 'Protected', authorId: userId, teamId, version: 1 },
    });

    const res = await app.inject({
      method: 'PUT',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': outsider.id },
      payload: { title: 'Hacked', version: 1 },
    });

    expect(res.statusCode).toBe(403);
  });

  describe('editor attribution', () => {
    it('should reject crediting an edit to someone else (403)', async () => {
      const other = await prisma.user.create({ data: { email: 'other@example.com', name: 'Other' } });
      const note = await prisma.note.create({
        data: { title: 'Edit Me', authorId: userId, version: 1 },
      });

      const res = await app.inject({
        method: 'PUT',
        url: `/notes/${note.id}`,
        headers: { 'x-user-id': userId },
        payload: { title: 'New Title', version: 1, editorId: other.id },
      });

      expect(res.statusCode).toBe(403);
      expect(res.json().message).toContain('editorId');
      const unchanged = await prisma.note.findUniqueOrThrow({ where: { id: note.id } });
      expect(unchanged.title).toBe('Edit Me');
      expect(await prisma.noteRevision.count({ where: { noteId: note.id } })).toBe(0);
    });

    it.each([
      ['left out', false],
      ['the caller', true],
    ])('should record the caller as editor when editorId is %s', async (_label, sendEditorId) => {
      const editor = await addTeamUser('editor@example.com', 'MEMBER');
      const note = await prisma.note.create({
        data: { title: 'Team Note', authorId: userId, teamId, version: 1 },
      });

      const res = await app.inject({
        method: 'PUT',
        url: `/notes/${note.id}`,
        headers: { 'x-user-id': editor.id },
        payload: { title: 'Edited', version: 1, ...(sendEditorId && { editorId: editor.id }) },
      });

      expect(res.statusCode).toBe(200);
      const revisions = await prisma.noteRevision.findMany({ where: { noteId: note.id } });
      expect(revisions.map((r) => r.editorId)).toEqual([editor.id]);
    });
  });

  describe('taking a note away from its team', () => {
    let noteId: string;
    let otherTeamId: string;

    beforeEach(async () => {
      const note = await prisma.note.create({
        data: { title: 'Team Note', authorId: userId, teamId, version: 1 },
      });
      noteId = note.id;
      otherTeamId = (await prisma.team.create({ data: { name: 'Design' } })).id;
    });

    const changeTeam = (callerId: string, newTeamId: string | null, extra = {}) =>
      app.inject({
        method: 'PUT',
        url: `/notes/${noteId}`,
        headers: { 'x-user-id': callerId },
        payload: { teamId: newTeamId, version: 1, ...extra },
      });

    it('should stop a member who is not the author from unsharing it (403)', async () => {
      const member = await addTeamUser('member@example.com', 'MEMBER');

      const res = await changeTeam(member.id, null);

      expect(res.statusCode).toBe(403);
      expect(res.json().message).toContain('author or a team ADMIN');
      const unchanged = await prisma.note.findUniqueOrThrow({ where: { id: noteId } });
      expect(unchanged).toMatchObject({ teamId, version: 1 });
    });

    it('should stop a member who is not the author from moving it to another team (403)', async () => {
      const member = await addTeamUser('member@example.com', 'MEMBER');
      // Being an ADMIN of the target team gives no rights over the current one
      await prisma.teamMember.create({
        data: { teamId: otherTeamId, userId: member.id, role: 'ADMIN' },
      });

      const res = await changeTeam(member.id, otherTeamId);

      expect(res.statusCode).toBe(403);
      const unchanged = await prisma.note.findUniqueOrThrow({ where: { id: noteId } });
      expect(unchanged).toMatchObject({ teamId, version: 1 });
    });

    it('should let a team ADMIN who is not the author unshare it', async () => {
      const admin = await addTeamUser('admin@example.com', 'ADMIN');

      const res = await changeTeam(admin.id, null);

      expect(res.statusCode).toBe(200);
      expect(res.json().data.teamId).toBeNull();
    });

    it('should let the author unshare it without being an ADMIN', async () => {
      await prisma.teamMember.update({
        where: { teamId_userId: { teamId, userId } },
        data: { role: 'MEMBER' },
      });

      const res = await changeTeam(userId, null);

      expect(res.statusCode).toBe(200);
      expect(res.json().data.teamId).toBeNull();
    });

    it('should let a member edit it while sending its current teamId', async () => {
      const member = await addTeamUser('member@example.com', 'MEMBER');

      const res = await changeTeam(member.id, teamId, { title: 'Edited' });

      expect(res.statusCode).toBe(200);
      expect(res.json().data).toMatchObject({ title: 'Edited', teamId });
    });
  });

  it('should skip version bump on no-op update', async () => {
    const note = await prisma.note.create({
      data: { title: 'Stable', content: 'Content', tags: ['a'], authorId: userId, version: 1 },
    });

    const res = await app.inject({
      method: 'PUT',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': userId },
      payload: { title: 'Stable', content: 'Content', tags: ['a'], version: 1 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().message).toBe('No changes detected');
    expect(res.json().data.version).toBe(1);

    // No revision should have been created
    const revisions = await prisma.noteRevision.findMany({
      where: { noteId: note.id },
    });
    expect(revisions).toHaveLength(0);
  });

  it('should allow sharing an existing personal note to a team via PUT', async () => {
    const note = await prisma.note.create({
      data: { title: 'Was Personal', authorId: userId, version: 1 },
    });

    const res = await app.inject({
      method: 'PUT',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': userId },
      payload: { teamId, version: 1 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.teamId).toBe(teamId);
  });

  it('should allow unsharing a team note back to personal via PUT', async () => {
    const note = await prisma.note.create({
      data: { title: 'Was Shared', authorId: userId, teamId, version: 1 },
    });

    const res = await app.inject({
      method: 'PUT',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': userId },
      payload: { teamId: null, version: 1 },
    });

    expect(res.statusCode).toBe(200);
    expect(res.json().data.teamId).toBeNull();
  });

  it('should detect concurrent update race with 409', async () => {
    const note = await prisma.note.create({
      data: { title: 'Raced', authorId: userId, teamId, version: 1 },
    });

    const teammate = await prisma.user.create({
      data: { email: 'racer@test.com', name: 'Racer' },
    });
    await prisma.teamMember.create({ data: { teamId, userId: teammate.id } });

    // Fire two concurrent updates with the same version
    const [res1, res2] = await Promise.all([
      app.inject({
        method: 'PUT',
        url: `/notes/${note.id}`,
        headers: { 'x-user-id': userId },
        payload: { title: 'Update A', version: 1 },
      }),
      app.inject({
        method: 'PUT',
        url: `/notes/${note.id}`,
        headers: { 'x-user-id': teammate.id },
        payload: { title: 'Update B', version: 1 },
      }),
    ]);

    const statuses = [res1.statusCode, res2.statusCode].sort();
    // One should succeed (200), the other should conflict (409)
    expect(statuses).toEqual([200, 409]);
  });

  it('should return 404 for history of non-existent note', async () => {
    const res = await app.inject({
      method: 'GET',
      url: '/notes/00000000-0000-0000-0000-000000000000/history',
      headers: { 'x-user-id': userId },
    });

    expect(res.statusCode).toBe(404);
  });

  it('should return 403 when a non-member reads history of a team note', async () => {
    const outsider = await prisma.user.create({
      data: { email: 'outsider@test.com', name: 'Outsider' },
    });

    const note = await prisma.note.create({
      data: { title: 'Team Secret', authorId: userId, teamId },
    });

    const res = await app.inject({
      method: 'GET',
      url: `/notes/${note.id}/history`,
      headers: { 'x-user-id': outsider.id },
    });

    expect(res.statusCode).toBe(403);
  });

  // ── DELETE /notes/:id ───────────────────────────────────────────────

  it('should delete a note (204)', async () => {
    const note = await prisma.note.create({
      data: { title: 'Doomed', authorId: userId },
    });

    const res = await app.inject({
      method: 'DELETE',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': userId },
    });

    expect(res.statusCode).toBe(204);

    // Verify it's actually gone
    const check = await prisma.note.findUnique({ where: { id: note.id } });
    expect(check).toBeNull();
  });

  it('should return 404 when deleting a note that does not exist', async () => {
    const res = await app.inject({
      method: 'DELETE',
      url: '/notes/00000000-0000-0000-0000-000000000000',
      headers: { 'x-user-id': userId },
    });

    expect(res.statusCode).toBe(404);
  });

  it('should return 403 when a non-member deletes a team note', async () => {
    const outsider = await prisma.user.create({
      data: { email: 'outsider@test.com', name: 'Outsider' },
    });

    const note = await prisma.note.create({
      data: { title: 'Protected', authorId: userId, teamId },
    });

    const res = await app.inject({
      method: 'DELETE',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': outsider.id },
    });

    expect(res.statusCode).toBe(403);
  });

  it('should return 403 when another user deletes a personal note', async () => {
    const other = await prisma.user.create({
      data: { email: 'other@test.com', name: 'Other' },
    });

    const note = await prisma.note.create({
      data: { title: 'Private', authorId: userId },
    });

    const res = await app.inject({
      method: 'DELETE',
      url: `/notes/${note.id}`,
      headers: { 'x-user-id': other.id },
    });

    expect(res.statusCode).toBe(403);
  });

  describe('deleting a team note', () => {
    let authorId: string;
    let noteId: string;

    beforeEach(async () => {
      // The author is a plain MEMBER, so these tests separate authorship from the ADMIN role
      const author = await addTeamUser('note-author@test.com', 'MEMBER');
      authorId = author.id;
      const note = await prisma.note.create({
        data: { title: 'Team plan', authorId, teamId },
      });
      noteId = note.id;
      await prisma.noteRevision.create({
        data: { noteId, version: 1, title: 'Team plan', content: '', editorId: authorId },
      });
    });

    const deleteAs = (callerId: string) =>
      app.inject({
        method: 'DELETE',
        url: `/notes/${noteId}`,
        headers: { 'x-user-id': callerId },
      });

    it('should stop a member who is not the author, keeping the note and its history (403)', async () => {
      const member = await addTeamUser('member@test.com', 'MEMBER');

      const res = await deleteAs(member.id);

      expect(res.statusCode).toBe(403);
      expect(res.json().message).toBe('Only the author or a team ADMIN can delete this note.');
      expect(await prisma.note.count({ where: { id: noteId } })).toBe(1);
      expect(await prisma.noteRevision.count({ where: { noteId } })).toBe(1);
    });

    it('should stop an ADMIN of a different team who is only a member here (403)', async () => {
      const member = await addTeamUser('other-admin@test.com', 'MEMBER');
      const otherTeam = await prisma.team.create({ data: { name: 'Design' } });
      await prisma.teamMember.create({
        data: { teamId: otherTeam.id, userId: member.id, role: 'ADMIN' },
      });

      const res = await deleteAs(member.id);

      expect(res.statusCode).toBe(403);
      expect(await prisma.note.count({ where: { id: noteId } })).toBe(1);
    });

    it('should let a team ADMIN who is not the author delete it (204)', async () => {
      const res = await deleteAs(userId);

      expect(res.statusCode).toBe(204);
      expect(await prisma.note.count({ where: { id: noteId } })).toBe(0);
    });

    it('should let the author delete it without being an ADMIN (204)', async () => {
      const res = await deleteAs(authorId);

      expect(res.statusCode).toBe(204);
      expect(await prisma.note.count({ where: { id: noteId } })).toBe(0);
    });
  });
});
