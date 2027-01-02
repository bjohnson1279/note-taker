import { createHash } from 'node:crypto';
import { describe, it, expect, beforeEach, afterAll } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildServer } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';

const PASSWORD = 'correct horse battery';
const DAY = 24 * 60 * 60 * 1000;

describe('Authentication', () => {
  let app: FastifyInstance;

  beforeEach(async () => {
    await prisma.noteRevision.deleteMany();
    await prisma.note.deleteMany();
    await prisma.teamMember.deleteMany();
    await prisma.team.deleteMany();
    await prisma.user.deleteMany();
    // A fresh server per test, so login attempts counted in one don't affect the next
    app = await buildServer();
    await app.ready();
    return () => app.close();
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const signUp = (payload: Record<string, unknown> = {}) =>
    app.inject({
      method: 'POST',
      url: '/users',
      payload: { email: 'alice@example.com', name: 'Alice', password: PASSWORD, ...payload },
    });

  const logIn = (email = 'alice@example.com', password = PASSWORD) =>
    app.inject({ method: 'POST', url: '/auth/login', payload: { email, password } });

  const listNotes = (headers: Record<string, string>) =>
    app.inject({ method: 'GET', url: '/notes', headers });

  const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

  const signUpAndLogIn = async () => {
    const user = (await signUp()).json();
    const { token } = (await logIn()).json();
    return { userId: user.id as string, token: token as string };
  };

  describe('signing up', () => {
    it('should store only a hash of the password and never return it', async () => {
      const res = await signUp();

      expect(res.statusCode).toBe(201);
      expect(Object.keys(res.json()).sort()).toEqual(['createdAt', 'email', 'id', 'name', 'updatedAt']);
      const stored = await prisma.credential.findUniqueOrThrow({ where: { userId: res.json().id } });
      expect(stored.passwordHash).toMatch(/^scrypt\$/);
      expect(stored.passwordHash).not.toContain(PASSWORD);
    });

    it('should salt hashes, so equal passwords look different', async () => {
      await signUp();
      await signUp({ email: 'bob@example.com' });

      const [a, b] = await prisma.credential.findMany();
      expect(a.passwordHash).not.toBe(b.passwordHash);
    });

    it('should require a password (400)', async () => {
      expect((await signUp({ password: undefined })).statusCode).toBe(400);
      expect(await prisma.user.count()).toBe(0);
    });

    it('should reject a password shorter than 12 characters (400)', async () => {
      expect((await signUp({ password: 'elevenchars' })).statusCode).toBe(400);
    });

    it('should reject a password longer than 128 characters (400)', async () => {
      expect((await signUp({ password: 'x'.repeat(129) })).statusCode).toBe(400);
    });

    it('should treat emails that differ only in case as the same account (409)', async () => {
      await signUp();
      expect((await signUp({ email: 'ALICE@example.com' })).statusCode).toBe(409);
    });

    it('should give one account to parallel sign-ups with the same email (201, then 409)', async () => {
      const results = await Promise.all([signUp(), signUp()]);

      expect(results.map((res) => res.statusCode).sort()).toEqual([201, 409]);
      for (const res of results) expect(res.body).not.toMatch(/prisma|constraint/i);
    });

    it('should allow 10 sign-ups per IP address, then block more (429)', async () => {
      const from = (remoteAddress: string, i: number) =>
        app.inject({
          method: 'POST',
          url: '/users',
          remoteAddress,
          payload: { email: `user${i}@example.com`, name: 'User', password: PASSWORD },
        });
      const allowed = await Promise.all(Array.from({ length: 10 }, (_, i) => from('192.0.2.1', i)));
      expect(allowed.every((res) => res.statusCode === 201)).toBe(true);

      const blocked = await from('192.0.2.1', 10);

      expect(blocked.statusCode).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect(await prisma.user.count()).toBe(10);
      expect((await from('192.0.2.2', 11)).statusCode).toBe(201);
    });
  });

  describe('logging in', () => {
    it('should return a token that works on protected routes', async () => {
      const user = (await signUp()).json();

      const res = await logIn();

      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.token.length).toBeGreaterThanOrEqual(43); // 256 random bits
      expect(body.userId).toBe(user.id);
      expect(new Date(body.expiresAt).getTime()).toBeGreaterThan(Date.now());
      expect((await listNotes(bearer(body.token))).statusCode).toBe(200);
    });

    it('should tell caches not to keep the token', async () => {
      await signUp();
      expect((await logIn()).headers['cache-control']).toBe('no-store');
    });

    it('should store only a hash of the token', async () => {
      const { token } = await signUpAndLogIn();

      const session = await prisma.session.findFirstOrThrow();
      expect(session.tokenHash).toBe(createHash('sha256').update(token).digest('hex'));
      expect(JSON.stringify(session)).not.toContain(token);
    });

    it('should accept the email in any case', async () => {
      await signUp();
      expect((await logIn('Alice@Example.com')).statusCode).toBe(200);
    });

    it('should answer a wrong password, an unknown email and an account without a password alike (401)', async () => {
      await signUp();
      await prisma.user.create({ data: { email: 'old@example.com', name: 'Old' } });

      const wrongPassword = await logIn('alice@example.com', 'wrong password here');
      const unknownEmail = await logIn('nobody@example.com');
      const noPassword = await logIn('old@example.com');

      for (const res of [wrongPassword, unknownEmail, noPassword]) {
        expect(res.statusCode).toBe(401);
        expect(res.json()).toEqual(wrongPassword.json());
      }
      expect(await prisma.session.count()).toBe(0);
    });

    it('should block an account after 10 attempts, even with the right password (429)', async () => {
      await signUp();
      await signUp({ email: 'bob@example.com' });
      const attempts = await Promise.all(
        Array.from({ length: 10 }, (_, i) =>
          logIn(i % 2 ? 'alice@example.com' : 'ALICE@example.com', 'wrong password here'),
        ),
      );
      expect(attempts.every((res) => res.statusCode === 401)).toBe(true);

      const blocked = await logIn();

      expect(blocked.statusCode).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect((await logIn('bob@example.com')).statusCode).toBe(200);
    });
  });

  // The attempt limiter remembers each email, so long ones could fill the memory
  describe('oversized input', () => {
    const emailOfLength = (length: number) => {
      const end = `@${'d'.repeat(60)}.${'d'.repeat(60)}.${'d'.repeat(60)}.example.com`;
      return 'a'.repeat(length - end.length) + end;
    };

    it('should accept an email of 254 characters and reject a longer one (400)', async () => {
      expect((await signUp({ email: emailOfLength(254) })).statusCode).toBe(201);
      expect((await logIn(emailOfLength(254))).statusCode).toBe(200);

      expect((await signUp({ email: emailOfLength(255) })).statusCode).toBe(400);
      expect((await logIn(emailOfLength(255))).statusCode).toBe(400);
    });

    it('should refuse a huge body before reading it all (413)', async () => {
      const huge = `${'a'.repeat(100_000)}@example.com`;
      expect((await signUp({ email: huge })).statusCode).toBe(413);
      expect((await logIn(huge)).statusCode).toBe(413);
    });
  });

  describe('using a session', () => {
    it('should reject a request without a token (401)', async () => {
      const res = await listNotes({});

      expect(res.statusCode).toBe(401);
      expect(res.headers['www-authenticate']).toBe('Bearer');
    });

    it('should ignore X-User-Id (401)', async () => {
      const { userId } = await signUpAndLogIn();
      expect((await listNotes({ 'x-user-id': userId })).statusCode).toBe(401);
    });

    it('should act as the token owner, whatever X-User-Id says', async () => {
      const { token } = await signUpAndLogIn();
      const bob = (await signUp({ email: 'bob@example.com' })).json();

      const res = await app.inject({
        method: 'POST',
        url: '/notes',
        headers: { ...bearer(token), 'x-user-id': bob.id },
        payload: { title: 'Forged', authorId: bob.id },
      });

      expect(res.statusCode).toBe(403);
    });

    it('should reject unknown tokens and other schemes (401)', async () => {
      const { token } = await signUpAndLogIn();
      const session = await prisma.session.findFirstOrThrow();

      for (const authorization of [
        'Bearer not-a-real-token',
        'Bearer ',
        token,
        `Basic ${token}`,
        `Bearer ${session.tokenHash}`, // a leaked database must not be enough to log in
        `Bearer ${session.id}`,
      ]) {
        expect((await listNotes({ authorization })).statusCode, authorization).toBe(401);
      }
    });

    it('should reject a session unused for 7 days, and remove it (401)', async () => {
      const { token } = await signUpAndLogIn();
      await prisma.session.updateMany({ data: { lastUsedAt: new Date(Date.now() - 7 * DAY - 1000) } });

      expect((await listNotes(bearer(token))).statusCode).toBe(401);
      expect(await prisma.session.count()).toBe(0);
    });

    it('should keep a session alive while it is used', async () => {
      const { token } = await signUpAndLogIn();
      await prisma.session.updateMany({ data: { lastUsedAt: new Date(Date.now() - 6 * DAY) } });

      expect((await listNotes(bearer(token))).statusCode).toBe(200);

      const { lastUsedAt } = await prisma.session.findFirstOrThrow();
      expect(Date.now() - lastUsedAt.getTime()).toBeLessThan(60_000);
    });

    it('should end a session 30 days after login, however active it is (401)', async () => {
      const { token } = await signUpAndLogIn();
      const { createdAt, expiresAt } = await prisma.session.findFirstOrThrow();
      expect(Math.round((expiresAt.getTime() - createdAt.getTime()) / DAY)).toBe(30);

      await prisma.session.updateMany({ data: { expiresAt: new Date(Date.now() - 1000) } });

      expect((await listNotes(bearer(token))).statusCode).toBe(401);
    });
  });

  describe('logging out', () => {
    it('should end that session at once and leave the others (204)', async () => {
      const { token } = await signUpAndLogIn();
      const other = (await logIn()).json().token;

      const res = await app.inject({ method: 'POST', url: '/auth/logout', headers: bearer(token) });

      expect(res.statusCode).toBe(204);
      expect((await listNotes(bearer(token))).statusCode).toBe(401);
      expect((await listNotes(bearer(other))).statusCode).toBe(200);
    });

    it('should require a session (401)', async () => {
      expect((await app.inject({ method: 'POST', url: '/auth/logout' })).statusCode).toBe(401);
    });
  });

  describe('logging out everywhere', () => {
    it('should end all of the caller\'s sessions and nobody else\'s (204)', async () => {
      const { token } = await signUpAndLogIn();
      const other = (await logIn()).json().token;
      await signUp({ email: 'bob@example.com' });
      const bob = (await logIn('bob@example.com')).json().token;

      const res = await app.inject({ method: 'POST', url: '/auth/logout-all', headers: bearer(token) });

      expect(res.statusCode).toBe(204);
      expect((await listNotes(bearer(token))).statusCode).toBe(401);
      expect((await listNotes(bearer(other))).statusCode).toBe(401);
      expect((await listNotes(bearer(bob))).statusCode).toBe(200);
    });

    it('should require a session (401)', async () => {
      expect((await app.inject({ method: 'POST', url: '/auth/logout-all' })).statusCode).toBe(401);
    });
  });

  describe('changing the password', () => {
    const NEW_PASSWORD = 'a completely new one';

    const changePassword = (token: string, payload: Record<string, unknown> = {}) =>
      app.inject({
        method: 'POST',
        url: '/auth/password',
        headers: bearer(token),
        payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD, ...payload },
      });

    it('should replace the password', async () => {
      const { token } = await signUpAndLogIn();

      expect((await changePassword(token)).statusCode).toBe(200);

      expect((await logIn()).statusCode).toBe(401);
      expect((await logIn('alice@example.com', NEW_PASSWORD)).statusCode).toBe(200);
    });

    it('should end every session, and return a new token to carry on with', async () => {
      const { token, userId } = await signUpAndLogIn();
      const other = (await logIn()).json().token;

      const res = await changePassword(token);

      expect(res.headers['cache-control']).toBe('no-store');
      expect(res.json().userId).toBe(userId);
      // The caller's own token ends too, since it may be the one that was stolen
      expect((await listNotes(bearer(token))).statusCode).toBe(401);
      expect((await listNotes(bearer(other))).statusCode).toBe(401);
      expect((await listNotes(bearer(res.json().token))).statusCode).toBe(200);
    });

    it('should leave other accounts alone', async () => {
      const { token } = await signUpAndLogIn();
      await signUp({ email: 'bob@example.com' });
      const bob = (await logIn('bob@example.com')).json().token;

      await changePassword(token);

      expect((await listNotes(bearer(bob))).statusCode).toBe(200);
      expect((await logIn('bob@example.com')).statusCode).toBe(200);
    });

    it('should need the current password, so a stolen token is not enough (403)', async () => {
      const { token } = await signUpAndLogIn();

      expect((await changePassword(token, { currentPassword: 'wrong password here' })).statusCode).toBe(403);

      expect((await listNotes(bearer(token))).statusCode).toBe(200);
      expect((await logIn()).statusCode).toBe(200);
    });

    it('should apply the sign-up rules to the new password, and reject the same one (400)', async () => {
      const { token } = await signUpAndLogIn();

      for (const newPassword of ['elevenchars', 'x'.repeat(129), undefined, PASSWORD]) {
        expect((await changePassword(token, { newPassword })).statusCode, newPassword).toBe(400);
      }
      expect((await logIn()).statusCode).toBe(200);
    });

    it('should block more than 10 attempts per account (429), without blocking logins', async () => {
      const { token } = await signUpAndLogIn();
      const wrong = { currentPassword: 'wrong password here' };
      const attempts = await Promise.all(Array.from({ length: 10 }, () => changePassword(token, wrong)));
      expect(attempts.every((res) => res.statusCode === 403)).toBe(true);

      const blocked = await changePassword(token);

      expect(blocked.statusCode).toBe(429);
      expect(Number(blocked.headers['retry-after'])).toBeGreaterThan(0);
      expect((await logIn()).statusCode).toBe(200);
    });

    it('should require a session (401)', async () => {
      const res = await app.inject({
        method: 'POST',
        url: '/auth/password',
        payload: { currentPassword: PASSWORD, newPassword: NEW_PASSWORD },
      });
      expect(res.statusCode).toBe(401);
    });

    it('should not let a login with the old password slip in during the change (401)', async () => {
      const { userId } = await signUpAndLogIn();

      // Hold the change open, so the login checks the old password before it is saved
      const login = await prisma.$transaction(
        async (tx) => {
          await tx.credential.update({ where: { userId }, data: { passwordHash: 'changed' } });
          await tx.session.deleteMany({ where: { userId } });
          const pending = logIn().then((res) => res);
          await Promise.race([pending, new Promise((resolve) => setTimeout(resolve, 2000))]);
          return { pending };
        },
        { timeout: 10_000 },
      );

      expect((await login.pending).statusCode).toBe(401);
      expect(await prisma.session.count()).toBe(0);
    });
  });
});
