import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest';
import { FastifyInstance } from 'fastify';
import { buildServer } from '../src/app.js';
import { prisma } from '../src/lib/prisma.js';

const PROXY = '10.0.0.5';

describe('Running behind a proxy', () => {
  let app: FastifyInstance | undefined;

  beforeEach(async () => {
    await prisma.user.deleteMany();
  });

  afterEach(async () => {
    vi.unstubAllEnvs();
    await app?.close();
    app = undefined;
  });

  afterAll(async () => {
    await prisma.$disconnect();
  });

  const start = async (trustProxy: string) => {
    vi.stubEnv('TRUST_PROXY', trustProxy);
    app = await buildServer();
    // Under /health, so it needs no session
    app.get('/health/caller', async (request) => request.ip);
    await app.ready();
    return app;
  };

  /** The address the app sees for a request from `remoteAddress` with this X-Forwarded-For. */
  const callerSeen = async (server: FastifyInstance, remoteAddress: string, forwardedFor: string) =>
    (
      await server.inject({
        url: '/health/caller',
        remoteAddress,
        headers: { 'x-forwarded-for': forwardedFor },
      })
    ).body;

  it('should give each visitor behind the proxy their own sign-up limit', async () => {
    const server = await start(PROXY);
    const signUp = (forwardedFor: string, i: number) =>
      server.inject({
        method: 'POST',
        url: '/users',
        remoteAddress: PROXY,
        headers: { 'x-forwarded-for': forwardedFor },
        payload: { email: `p${i}@example.com`, name: 'P', password: 'a long enough password' },
      });
    await Promise.all(Array.from({ length: 10 }, (_, i) => signUp('192.0.2.1', i)));

    expect((await signUp('192.0.2.1', 10)).statusCode).toBe(429);
    // The proxy adds the real address last, so anything before it is the visitor's own claim
    expect((await signUp('203.0.113.9, 192.0.2.1', 11)).statusCode).toBe(429);
    expect((await signUp('192.0.2.2', 12)).statusCode).toBe(201);
  });

  it('should ignore X-Forwarded-For unless a proxy is set', async () => {
    const server = await start('');
    expect(await callerSeen(server, PROXY, '192.0.2.1')).toBe(PROXY);
  });

  it('should ignore X-Forwarded-For from anyone but the proxy', async () => {
    const server = await start(PROXY);
    expect(await callerSeen(server, '198.51.100.7', '192.0.2.1')).toBe('198.51.100.7');
  });

  it('should accept several proxies and ranges', async () => {
    const server = await start('10.0.0.0/24, 172.20.0.3');

    expect(await callerSeen(server, '10.0.0.77', '192.0.2.1')).toBe('192.0.2.1');
    expect(await callerSeen(server, '172.20.0.3', '192.0.2.1, 10.0.0.8')).toBe('192.0.2.1');
    expect(await callerSeen(server, '10.0.1.1', '192.0.2.1')).toBe('10.0.1.1');
  });

  it.each(['true', '1', 'nonsense', '10.0.0.0/99', '0.0.0.0/0'])(
    'should refuse to start with TRUST_PROXY=%s',
    async (value) => {
      vi.stubEnv('TRUST_PROXY', value);
      await expect(buildServer()).rejects.toThrow(/TRUST_PROXY/);
    },
  );
});
