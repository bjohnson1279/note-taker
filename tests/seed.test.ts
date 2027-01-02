import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { verifyPassword } from '../src/lib/password.js';
import { prisma } from '../src/lib/prisma.js';

// Run the real script in its own process, as `npm run seed` does.
// It inherits this worker's DATABASE_URL, which is always the test database.
const tsxCli = createRequire(import.meta.url).resolve('tsx/cli');
const runSeed = () =>
  execFileSync(process.execPath, [tsxCli, 'prisma/seed.ts'], { stdio: 'pipe' });

// Each run starts a new process, which can be slow on a busy computer
describe('Demo data seed', { timeout: 60_000 }, () => {
  beforeEach(async () => {
    await prisma.noteRevision.deleteMany();
    await prisma.note.deleteMany();
    await prisma.teamMember.deleteMany();
    await prisma.team.deleteMany();
    await prisma.user.deleteMany();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const createRealNote = async (title: string) => {
    const author = await prisma.user.upsert({
      where: { email: 'real@test.com' },
      update: {},
      create: { email: 'real@test.com', name: 'Real' },
    });
    return prisma.note.create({
      data: {
        title,
        authorId: author.id,
        version: 2,
        revisions: { create: { version: 1, title, content: 'First draft', editorId: author.id } },
      },
    });
  };

  it('should keep the history of notes it did not create', async () => {
    const note = await createRealNote('My own note');

    runSeed();

    expect(await prisma.noteRevision.count({ where: { noteId: note.id } })).toBe(1);
  });

  it('should keep a real note that has the same title as a demo note', async () => {
    const note = await createRealNote('API Design Principles');

    runSeed();

    expect(await prisma.note.count({ where: { id: note.id } })).toBe(1);
    expect(await prisma.noteRevision.count({ where: { noteId: note.id } })).toBe(1);
  });

  it('should not duplicate the demo data when run twice', async () => {
    runSeed();
    runSeed();

    expect(await prisma.user.count()).toBe(4);
    expect(await prisma.note.count()).toBe(6);
    expect(await prisma.noteRevision.count()).toBe(1);
  });

  it('should print a new random password that logs the demo users in', async () => {
    const passwords = [runSeed(), runSeed()].map(
      (output) => /Password for every demo user: (\S+)/.exec(output.toString())?.[1],
    );
    expect(passwords[0]).toBeDefined();
    expect(passwords[1]).not.toBe(passwords[0]);

    const { passwordHash } = await prisma.credential.findFirstOrThrow({
      where: { user: { email: 'alice.chen@example.com' } },
    });
    expect(await verifyPassword(passwords[1]!, passwordHash)).toBe(true);
    expect(await verifyPassword(passwords[0]!, passwordHash)).toBe(false);
  });
});
