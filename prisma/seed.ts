import { randomBytes } from 'node:crypto';
import { PrismaClient, TeamRole } from '@prisma/client';
import { hashPassword } from '../src/lib/password.js';

const prisma = new PrismaClient();

/**
 * Seeds the database with realistic demo data so the API can be explored
 * immediately after `npm run seed`.
 *
 * Idempotent — can be re-run without duplicates. Re-running resets the demo
 * users' demo notes, and leaves every other note and its history alone.
 */
async function main() {
  console.log('🌱 Seeding database...\n');

  // ── Users ───────────────────────────────────────────────────────────
  const alice = await prisma.user.upsert({
    where: { email: 'alice.chen@example.com' },
    update: {},
    create: { email: 'alice.chen@example.com', name: 'Alice Chen' },
  });

  const bob = await prisma.user.upsert({
    where: { email: 'bob.martinez@example.com' },
    update: {},
    create: { email: 'bob.martinez@example.com', name: 'Bob Martinez' },
  });

  const carol = await prisma.user.upsert({
    where: { email: 'carol.nguyen@example.com' },
    update: {},
    create: { email: 'carol.nguyen@example.com', name: 'Carol Nguyen' },
  });

  const dave = await prisma.user.upsert({
    where: { email: 'dave.johnson@example.com' },
    update: {},
    create: { email: 'dave.johnson@example.com', name: 'Dave Johnson' },
  });

  console.log(`  ✔ Users: ${alice.name}, ${bob.name}, ${carol.name}, ${dave.name}`);

  // ── Passwords ───────────────────────────────────────────────────────
  // Random on every run: a password written here would open these accounts
  // on any server that was ever seeded. Their old sessions end too.
  const demoUserIds = [alice.id, bob.id, carol.id, dave.id];
  const password = randomBytes(12).toString('base64url');
  const passwordHash = await hashPassword(password);
  for (const userId of demoUserIds) {
    await prisma.credential.upsert({
      where: { userId },
      update: { passwordHash },
      create: { userId, passwordHash },
    });
  }
  await prisma.session.deleteMany({ where: { userId: { in: demoUserIds } } });

  // ── Teams ───────────────────────────────────────────────────────────
  const backend = await prisma.team.upsert({
    where: { name: 'Backend Engineering' },
    update: {},
    create: {
      name: 'Backend Engineering',
      description: 'API design, database architecture, and service reliability',
    },
  });

  const platform = await prisma.team.upsert({
    where: { name: 'Platform Security' },
    update: {},
    create: {
      name: 'Platform Security',
      description: 'Zero-trust architecture, compliance, and vulnerability management',
    },
  });

  console.log(`  ✔ Teams: ${backend.name}, ${platform.name}`);

  // ── Team Memberships ────────────────────────────────────────────────
  const memberships = [
    { teamId: backend.id, userId: alice.id, role: TeamRole.ADMIN },
    { teamId: backend.id, userId: bob.id, role: TeamRole.MEMBER },
    { teamId: backend.id, userId: carol.id, role: TeamRole.MEMBER },
    { teamId: platform.id, userId: carol.id, role: TeamRole.ADMIN },
    { teamId: platform.id, userId: dave.id, role: TeamRole.MEMBER },
  ];

  for (const m of memberships) {
    await prisma.teamMember.upsert({
      where: { teamId_userId: { teamId: m.teamId, userId: m.userId } },
      update: {},
      create: m,
    });
  }

  console.log(`  ✔ Memberships: ${memberships.length} team-member links`);

  // ── Notes ───────────────────────────────────────────────────────────
  // Clean existing seeded notes (their revisions are deleted with them).
  // Match on the demo authors too, so a real note with the same title is kept.
  await prisma.note.deleteMany({
    where: {
      authorId: { in: demoUserIds },
      title: {
        in: [
          'API Design Principles',
          'Sprint Retro Action Items',
          'Database Indexing Cheat Sheet',
          'Personal Study Plan',
          'Incident Response Runbook',
          'Zero-Trust Network Segmentation',
        ],
      },
    },
  });

  const [note1, note2, note3, note4, note5, note6] = await Promise.all([
    // Team notes — shared with Backend Engineering
    prisma.note.create({
      data: {
        title: 'API Design Principles',
        content: [
          '## RESTful API Guidelines',
          '',
          '1. Use nouns for resources, verbs for actions',
          '2. Return proper HTTP status codes (201 Created, 409 Conflict, etc.)',
          '3. Version your API from day one',
          '4. Use cursor-based pagination for large collections',
          '5. Document every endpoint with OpenAPI/Swagger',
          '',
          '> "APIs are like user interfaces — except your users are developers."',
        ].join('\n'),
        tags: ['api', 'architecture', 'rest'],
        authorId: alice.id,
        teamId: backend.id,
      },
    }),

    prisma.note.create({
      data: {
        title: 'Sprint Retro Action Items',
        content: [
          '### What went well',
          '- OCC implementation landed with zero production incidents',
          '- Swagger docs auto-generation saved hours of documentation work',
          '',
          '### What to improve',
          '- [x] Add cursor-based pagination before the data grows',
          '- [x] Set up keyword search on notes',
          '- [x] Add rate limiting and revision tracking',
        ].join('\n'),
        tags: ['agile', 'retro', 'engineering'],
        authorId: bob.id,
        teamId: backend.id,
        version: 2, // Simulating an updated note
      },
    }),

    prisma.note.create({
      data: {
        title: 'Database Indexing Cheat Sheet',
        content: [
          '## When to add an index',
          '',
          '- Foreign keys used in JOINs → always index',
          '- Columns in WHERE clauses with high cardinality → index',
          '- Columns used in ORDER BY → consider a covering index',
          '',
          '## When NOT to index',
          '',
          '- Small tables (< 1000 rows) → sequential scan is faster',
          '- Columns with low cardinality (boolean flags)',
          '- Tables with heavy INSERT/UPDATE workloads (index maintenance cost)',
        ].join('\n'),
        tags: ['database', 'postgresql', 'performance'],
        authorId: carol.id,
        teamId: backend.id,
      },
    }),

    // Personal note — only visible to the author
    prisma.note.create({
      data: {
        title: 'Personal Study Plan',
        content: [
          '## Q4 Learning Goals',
          '',
          '- [ ] Complete distributed systems course',
          '- [ ] Read "Designing Data-Intensive Applications" chapters 5-9',
          '- [ ] Build a toy Raft consensus implementation',
          '- [ ] Practice system design interviews',
        ].join('\n'),
        tags: ['career', 'learning', 'distributed-systems'],
        authorId: alice.id,
      },
    }),

    // Team notes — shared with Platform Security
    prisma.note.create({
      data: {
        title: 'Incident Response Runbook',
        content: [
          '## Severity Classification',
          '',
          '| Sev | Impact | Response Time |',
          '|-----|--------|---------------|',
          '| P0  | Service down | 15 min |',
          '| P1  | Major degradation | 1 hour |',
          '| P2  | Minor impact | 4 hours |',
          '',
          '## Steps',
          '1. Acknowledge the alert in PagerDuty',
          '2. Open an incident channel in Slack',
          '3. Identify blast radius and affected customers',
          '4. Communicate status to stakeholders every 30 minutes',
        ].join('\n'),
        tags: ['security', 'devops', 'incident-response'],
        authorId: carol.id,
        teamId: platform.id,
      },
    }),

    prisma.note.create({
      data: {
        title: 'Zero-Trust Network Segmentation',
        content: [
          '## Principles',
          '',
          '- Never trust, always verify',
          '- Least privilege access',
          '- Micro-segmentation over perimeter security',
          '- Continuous monitoring and logging',
          '',
          '## Implementation Notes',
          '- Service mesh (Istio) for mTLS between services',
          '- OPA/Gatekeeper policies for Kubernetes admission control',
          '- Network policies to restrict pod-to-pod communication',
        ].join('\n'),
        tags: ['security', 'zero-trust', 'networking'],
        authorId: dave.id,
        teamId: platform.id,
      },
    }),
  ]);

  // Seed a prior revision snapshot for note2 (Sprint Retro Action Items)
  await prisma.noteRevision.create({
    data: {
      noteId: note2.id,
      version: 1,
      title: 'Sprint Retro Action Items',
      content: '### Initial draft of sprint retro items',
      tags: ['agile', 'retro'],
      editorId: bob.id,
    },
  });

  console.log(`  ✔ Notes: 6 (5 team-shared, 1 personal)`);
  console.log(`  ✔ Revision History: Snapshot seeded for note "${note2.title}"`);

  // ── Summary ─────────────────────────────────────────────────────────
  console.log('\n✅ Seed complete!\n');
  console.log(`Password for every demo user: ${password}`);
  console.log('(Shown once. Run the seed again for a new one.)\n');
  console.log('Log in, then send the returned token with each request:');
  console.log(
    `  curl -X POST http://localhost:3000/auth/login -H "Content-Type: application/json" ` +
      `-d '{"email":"${alice.email}","password":"${password}"}'`,
  );
  console.log('  curl -H "Authorization: Bearer <token>" http://localhost:3000/notes');
  console.log('  curl -H "Authorization: Bearer <token>" "http://localhost:3000/notes?tag=api"');
  console.log(`  curl -H "Authorization: Bearer <token>" http://localhost:3000/notes/${note2.id}/history`);
  console.log('  GET  http://localhost:3000/docs        ← Swagger UI');
}

main()
  .catch((e) => {
    console.error('❌ Seed failed:', e);
    process.exit(1);
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
