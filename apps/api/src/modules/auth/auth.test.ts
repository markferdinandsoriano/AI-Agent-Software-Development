import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { errorResponseSchema, meResponseSchema } from '@aico/shared';
import {
  authed,
  CLIENT_HEADERS,
  createMemberSession,
  createTestApp,
  sessionCookie,
  signUp,
  TEST_PASSWORD,
  testPrisma,
  uniqueEmail,
} from '../../../test/helpers.ts';
import { hashPassword } from './password.ts';
import { requireOrg } from '../../plugins/auth.ts';
import type { PrismaClient } from '@aico/database';
import { AppError } from '../../lib/errors.ts';
import { isUniqueConstraintError } from '../../lib/prisma-errors.ts';
import { signUp as signUpService } from './signup-service.ts';
import { fingerprint, hashToken } from './tokens.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const tokenOf = (cookie: string) => cookie.split('=')[1]!;

function login(email: string, password = TEST_PASSWORD) {
  return app.inject({ method: 'POST', url: '/api/v1/auth/login', headers: CLIENT_HEADERS, payload: { email, password } });
}

describe('POST /auth/signup', () => {
  it('creates the user, organization, owner membership, default departments and audit trail', async () => {
    const email = uniqueEmail('founder');
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      headers: CLIENT_HEADERS,
      payload: { name: 'Founder', email, password: TEST_PASSWORD, organizationName: 'Acme AI' },
    });
    expect(response.statusCode).toBe(201);
    const me = meResponseSchema.parse(response.json());
    expect(me.activeOrganization).toMatchObject({ organizationName: 'Acme AI', role: 'OWNER' });

    const cookie = response.cookies.find((c) => c.name === 'aico_session');
    expect(cookie).toMatchObject({ httpOnly: true, sameSite: 'Lax', path: '/' });

    const organizationId = me.activeOrganization!.organizationId;
    expect(await testPrisma.department.count({ where: { organizationId } })).toBe(9);
    const actions = (await testPrisma.auditLog.findMany({ where: { organizationId } })).map((a) => a.action);
    expect(actions).toEqual(expect.arrayContaining(['organization.created', 'user.signed_up']));

    const user = await testPrisma.user.findUniqueOrThrow({ where: { email } });
    expect(user.passwordHash.startsWith('$argon2id$')).toBe(true);
    const session = await testPrisma.session.findFirstOrThrow({ where: { userId: user.id } });
    expect(session.tokenHash).toBe(hashToken(cookie!.value));
  });

  it('rejects a duplicate email regardless of case and whitespace', async () => {
    const owner = await signUp(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      headers: CLIENT_HEADERS,
      payload: { name: 'Again', email: `  ${owner.email.toUpperCase()} `, password: TEST_PASSWORD, organizationName: 'X' },
    });
    expect(response.statusCode).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('CONFLICT');
  });

  it('returns field-level validation details', async () => {
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/signup',
      headers: CLIENT_HEADERS,
      payload: { name: '   ', email: 'bad', password: 'short', organizationName: 'X' },
    });
    expect(response.statusCode).toBe(400);
    const body = errorResponseSchema.parse(response.json());
    expect(body.error.code).toBe('VALIDATION_FAILED');
    expect(JSON.stringify(body.error.details)).toMatch(/password/);
  });
});

describe('POST /auth/login', () => {
  it('signs in with a differently-cased, padded email', async () => {
    const owner = await signUp(app);
    const response = await login(`  ${owner.email.toUpperCase()}  `);
    expect(response.statusCode).toBe(200);
    expect(meResponseSchema.parse(response.json()).user.id).toBe(owner.userId);
  });

  it('audits a successful login', async () => {
    const owner = await signUp(app);
    const before = await testPrisma.auditLog.count({ where: { action: 'user.logged_in', actorUserId: owner.userId } });
    expect((await login(owner.email)).statusCode).toBe(200);
    expect(await testPrisma.auditLog.count({ where: { action: 'user.logged_in', actorUserId: owner.userId } })).toBe(before + 1);
  });

  it('returns the same error for a wrong password and an unknown email', async () => {
    const owner = await signUp(app);
    const wrongPassword = await login(owner.email, 'definitely wrong password');
    const unknownEmail = await login(uniqueEmail('ghost'));
    expect(wrongPassword.statusCode).toBe(401);
    expect(unknownEmail.statusCode).toBe(401);
    expect(wrongPassword.json()).toEqual(unknownEmail.json());
  });

  it('rate limits repeated attempts', async () => {
    const limited = await createTestApp({ AUTH_RATE_LIMIT_MAX: '3' });
    try {
      const attempt = () =>
        limited.inject({
          method: 'POST',
          url: '/api/v1/auth/login',
          headers: CLIENT_HEADERS,
          payload: { email: uniqueEmail(), password: 'whatever password' },
        });
      for (let i = 0; i < 3; i += 1) expect((await attempt()).statusCode).toBe(401);
      const blocked = await attempt();
      expect(blocked.statusCode).toBe(429);
      expect(errorResponseSchema.parse(blocked.json()).error.code).toBe('RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});

describe('sessions', () => {
  it('requires a valid session for /auth/me', async () => {
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me' })).statusCode).toBe(401);
    const garbage = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: 'aico_session=nope' } });
    expect(garbage.statusCode).toBe(401);
  });

  it('logout revokes the session', async () => {
    const owner = await signUp(app);
    const logout = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: authed(owner.cookie) });
    expect(logout.statusCode).toBe(204);
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: owner.cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('rejects expired sessions', async () => {
    const owner = await signUp(app);
    await testPrisma.session.update({
      where: { tokenHash: hashToken(tokenOf(owner.cookie)) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const me = await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: owner.cookie } });
    expect(me.statusCode).toBe(401);
  });

  it('extends expiry when the session was last used over an hour ago', async () => {
    const owner = await signUp(app);
    const where = { tokenHash: hashToken(tokenOf(owner.cookie)) };
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    const soon = new Date(Date.now() + 60 * 1000);
    await testPrisma.session.update({ where, data: { lastUsedAt: twoHoursAgo, expiresAt: soon } });
    await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: owner.cookie } });
    const session = await testPrisma.session.findUniqueOrThrow({ where });
    expect(session.expiresAt.getTime()).toBeGreaterThan(Date.now() + 6 * 24 * 60 * 60 * 1000);
  });
});

describe('POST /auth/switch-organization', () => {
  it('switches to another organization the user belongs to', async () => {
    const owner = await signUp(app, { organizationName: 'First' });
    const other = await signUp(app, { organizationName: 'Second' });
    await testPrisma.membership.create({
      data: { organizationId: other.organizationId, userId: owner.userId, role: 'VIEWER' },
    });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: authed(owner.cookie),
      payload: { organizationId: other.organizationId },
    });
    expect(response.statusCode).toBe(200);
    expect(meResponseSchema.parse(response.json()).activeOrganization).toMatchObject({
      organizationName: 'Second',
      role: 'VIEWER',
    });
  });

  it('returns 404 for an organization the user does not belong to', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: authed(owner.cookie),
      payload: { organizationId: stranger.organizationId },
    });
    expect(response.statusCode).toBe(404);
  });
});

describe('cookie helper', () => {
  it('extracts the session cookie from a login response', async () => {
    const owner = await signUp(app);
    expect(sessionCookie(await login(owner.email))).toMatch(/^aico_session=/);
  });
});

describe('security properties', () => {
  it('sets a hardened cookie and Secure only in production', async () => {
    const owner = await signUp(app);
    const response = await login(owner.email);
    expect(response.cookies.find((c) => c.name === 'aico_session')).toMatchObject({
      httpOnly: true,
      sameSite: 'Lax',
      path: '/',
    });
    expect(response.cookies.find((c) => c.name === 'aico_session')?.secure).toBeUndefined();

    const prodApp = await createTestApp({ NODE_ENV: 'production', WEB_ORIGIN: 'https://app.example.com' });
    try {
      const prod = await prodApp.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: CLIENT_HEADERS,
        payload: { email: owner.email, password: TEST_PASSWORD },
      });
      expect(prod.statusCode).toBe(200);
      expect(prod.cookies.find((c) => c.name === 'aico_session')).toMatchObject({ secure: true, httpOnly: true });
    } finally {
      await prodApp.close();
    }
  });

  it('issues a fresh session token on every login and stores only hashes', async () => {
    const owner = await signUp(app);
    const first = sessionCookie(await login(owner.email));
    const second = sessionCookie(await login(owner.email));
    expect(first).not.toBe(second);
    expect(first).not.toBe(owner.cookie);
    const rows = await testPrisma.session.findMany({ where: { userId: owner.userId } });
    expect(rows).toHaveLength(3);
    for (const row of rows) {
      expect([owner.cookie, first, second].map((c) => tokenOf(c))).not.toContain(row.tokenHash);
    }
  });

  it('identical rejection body for unknown email and wrong password sets no cookie', async () => {
    const owner = await signUp(app);
    const wrong = await login(owner.email, 'definitely wrong password');
    expect(wrong.cookies).toHaveLength(0);
    errorResponseSchema.parse(wrong.json());
  });

  it('does not accept credentials or session tokens from the query string', async () => {
    const owner = await signUp(app);
    const viaQuery = await app.inject({
      method: 'POST',
      url: `/api/v1/auth/login?email=${encodeURIComponent(owner.email)}&password=${encodeURIComponent(TEST_PASSWORD)}`,
      headers: CLIENT_HEADERS,
    });
    expect(viaQuery.statusCode).toBe(400);
    expect(viaQuery.cookies).toHaveLength(0);
    const token = tokenOf(owner.cookie);
    const me = await app.inject({ method: 'GET', url: `/api/v1/auth/me?aico_session=${token}&token=${token}` });
    expect(me.statusCode).toBe(401);
  });

  it('rejects mutating auth routes without the client header', async () => {
    const owner = await signUp(app);
    for (const url of ['/api/v1/auth/login', '/api/v1/auth/signup', '/api/v1/auth/logout', '/api/v1/auth/switch-organization']) {
      const response = await app.inject({
        method: 'POST',
        url,
        headers: { cookie: owner.cookie },
        payload: { email: owner.email, password: TEST_PASSWORD },
      });
      expect(response.statusCode).toBe(403);
      expect(errorResponseSchema.parse(response.json()).error.code).toBe('CSRF_REJECTED');
    }
    // The session survives the rejected logout.
    expect((await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: owner.cookie } })).statusCode).toBe(200);
  });

  it('rate limits signup per IP with a RATE_LIMITED error body', async () => {
    const limited = await createTestApp({ AUTH_RATE_LIMIT_MAX: '2' });
    try {
      const attempt = () =>
        limited.inject({
          method: 'POST',
          url: '/api/v1/auth/signup',
          headers: CLIENT_HEADERS,
          payload: { name: '', email: 'bad', password: 'x', organizationName: '' },
        });
      for (let i = 0; i < 2; i += 1) expect((await attempt()).statusCode).toBe(400);
      const blocked = await attempt();
      expect(blocked.statusCode).toBe(429);
      expect(errorResponseSchema.parse(blocked.json()).error.code).toBe('RATE_LIMITED');
    } finally {
      await limited.close();
    }
  });
});

describe('requireOrg guard', () => {
  it('enforces role and organization membership', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const guarded = await createTestApp(
      {},
      {
        configure: (a) => {
          a.get('/probe/viewer', async (request) => requireOrg(request, 'VIEWER'));
          a.get('/probe/admin', async (request) => requireOrg(request, 'ADMIN'));
        },
      },
    );
    try {
      const get = (url: string, cookie?: string) =>
        guarded.inject({ method: 'GET', url, headers: cookie ? { cookie } : {} });
      expect((await get('/probe/viewer')).statusCode).toBe(401);
      expect((await get('/probe/viewer', viewer.cookie)).statusCode).toBe(200);
      expect((await get('/probe/admin', viewer.cookie)).statusCode).toBe(403);
      const ownerResult = await get('/probe/admin', owner.cookie);
      expect(ownerResult.json()).toMatchObject({ organizationId: owner.organizationId, role: 'OWNER' });

      const orphan = await testPrisma.user.create({
        data: { email: uniqueEmail('orphan'), name: 'Orphan', passwordHash: await hashPassword(TEST_PASSWORD) },
      });
      const orphanLogin = await login(orphan.email);
      expect(orphanLogin.statusCode).toBe(200);
      const noOrg = await get('/probe/viewer', sessionCookie(orphanLogin));
      expect(noOrg.statusCode).toBe(403);
      expect(errorResponseSchema.parse(noOrg.json()).error.code).toBe('NO_ORGANIZATION');
    } finally {
      await guarded.close();
    }
  });
});

const DAY_MS = 24 * 60 * 60 * 1000;
const sessionWhere = (cookie: string) => ({ tokenHash: hashToken(tokenOf(cookie)) });
const meWith = (cookie: string) => app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie } });

describe('fix round 1', () => {
  it('retries signup with a fresh slug on an organization slug collision', async () => {
    const taken = `clash-${randomUUID().slice(0, 8)}`;
    await testPrisma.organization.create({ data: { name: 'Existing', slug: taken } });
    const slugs = [taken, `fresh-${randomUUID().slice(0, 8)}`];
    const calls: string[] = [];
    const email = uniqueEmail('slug');
    await signUpService(
      testPrisma,
      { name: 'Slug', email, password: TEST_PASSWORD, organizationName: 'Whatever' },
      null,
      () => {
        const slug = slugs[Math.min(calls.length, 1)]!;
        calls.push(slug);
        return slug;
      },
    );
    expect(calls).toEqual(slugs);
    const user = await testPrisma.user.findUniqueOrThrow({ where: { email }, include: { memberships: { include: { organization: true } } } });
    expect(user.memberships[0]?.organization.slug).toBe(slugs[1]);
  });

  it('gives up after three slug collisions', async () => {
    const taken = `clash-${randomUUID().slice(0, 8)}`;
    await testPrisma.organization.create({ data: { name: 'Existing', slug: taken } });
    let calls = 0;
    const error: unknown = await signUpService(
      testPrisma,
      { name: 'Slug', email: uniqueEmail('slug'), password: TEST_PASSWORD, organizationName: 'X' },
      null,
      () => {
        calls += 1;
        return taken;
      },
    ).catch((caught: unknown) => caught);
    expect(isUniqueConstraintError(error)).toBe(true);
    expect(calls).toBe(3);
  });

  it('reports a conflict when the email is taken between the pre-check and the transaction', async () => {
    const email = uniqueEmail('race');
    // The email is claimed after signUp's pre-check passes, just before its transaction starts.
    const racing = {
      user: testPrisma.user,
      $transaction: async (...args: Parameters<typeof testPrisma.$transaction>) => {
        await testPrisma.user.create({ data: { email, name: 'Winner', passwordHash: 'x' } });
        return testPrisma.$transaction(...args);
      },
    } as unknown as PrismaClient;
    const error: unknown = await signUpService(
      racing,
      { name: 'Loser', email, password: TEST_PASSWORD, organizationName: 'X' },
      null,
    ).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(AppError);
    expect(error).toMatchObject({ statusCode: 409, code: 'CONFLICT' });
  });

  it('rejects a session older than 30 days even when recently used', async () => {
    const owner = await signUp(app);
    await testPrisma.session.update({
      where: sessionWhere(owner.cookie),
      data: { createdAt: new Date(Date.now() - 31 * DAY_MS), lastUsedAt: new Date(), expiresAt: new Date(Date.now() + DAY_MS) },
    });
    expect((await meWith(owner.cookie)).statusCode).toBe(401);
  });

  it('never refreshes expiry beyond createdAt + 30 days', async () => {
    const owner = await signUp(app);
    const createdAt = new Date(Date.now() - 29 * DAY_MS);
    await testPrisma.session.update({
      where: sessionWhere(owner.cookie),
      data: { createdAt, lastUsedAt: new Date(Date.now() - 2 * 60 * 60 * 1000), expiresAt: new Date(Date.now() + 60_000) },
    });
    expect((await meWith(owner.cookie)).statusCode).toBe(200);
    const row = await testPrisma.session.findUniqueOrThrow({ where: sessionWhere(owner.cookie) });
    expect(row.expiresAt.getTime()).toBe(createdAt.getTime() + 30 * DAY_MS);
  });

  it('logout is idempotent and always clears the cookie', async () => {
    const owner = await signUp(app);
    const first = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: authed(owner.cookie) });
    expect(first.statusCode).toBe(204);
    const again = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: authed(owner.cookie) });
    expect(again.statusCode).toBe(204);
    expect(again.cookies.find((c) => c.name === 'aico_session')).toMatchObject({ value: '', httpOnly: true, sameSite: 'Lax', path: '/' });
    const none = await app.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: CLIENT_HEADERS });
    expect(none.statusCode).toBe(204);
    const logouts = await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'user.logged_out' } });
    expect(logouts).toBe(1);
  });

  it('clears the cookie with Secure in production', async () => {
    const prodApp = await createTestApp({ NODE_ENV: 'production', WEB_ORIGIN: 'https://app.example.com' });
    try {
      const response = await prodApp.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: CLIENT_HEADERS });
      expect(response.statusCode).toBe(204);
      expect(response.cookies.find((c) => c.name === 'aico_session')).toMatchObject({ secure: true, httpOnly: true, sameSite: 'Lax' });
    } finally {
      await prodApp.close();
    }
  });

  it('logs failed logins with a hashed email only', async () => {
    const warnings: unknown[] = [];
    const logged = await createTestApp(
      {},
      {
        configure: (a) => {
          a.addHook('onRequest', async (request) => {
            request.log = Object.assign(Object.create(request.log) as typeof request.log, {
              warn: (entry: unknown) => void warnings.push(entry),
            });
          });
        },
      },
    );
    try {
      const email = uniqueEmail('ghost');
      const response = await logged.inject({
        method: 'POST',
        url: '/api/v1/auth/login',
        headers: CLIENT_HEADERS,
        payload: { email, password: 'whatever password' },
      });
      expect(response.statusCode).toBe(401);
      expect(warnings).toEqual([{ event: 'auth.login_failed', emailHash: fingerprint(email), ip: expect.any(String) }]);
      expect(JSON.stringify(warnings)).not.toContain(email);
      expect(fingerprint(email)).toMatch(/^[0-9a-f]{16}$/);
    } finally {
      await logged.close();
    }
  });

  it('switching to the already-active organization writes nothing', async () => {
    const owner = await signUp(app);
    const before = await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId } });
    const response = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: authed(owner.cookie),
      payload: { organizationId: owner.organizationId },
    });
    expect(response.statusCode).toBe(200);
    expect(meResponseSchema.parse(response.json()).activeOrganization?.organizationId).toBe(owner.organizationId);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId } })).toBe(before);
  });

  it('audits a real switch with the previous organization', async () => {
    const owner = await signUp(app);
    const other = await signUp(app);
    await testPrisma.membership.create({ data: { organizationId: other.organizationId, userId: owner.userId, role: 'VIEWER' } });
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: authed(owner.cookie),
      payload: { organizationId: other.organizationId },
    });
    const audit = await testPrisma.auditLog.findFirstOrThrow({
      where: { organizationId: other.organizationId, action: 'session.organization_switched' },
    });
    expect(audit.metadata).toEqual({ fromOrganizationId: owner.organizationId });
  });

  it('responds 401 when the session is revoked between the auth hook and the handler', async () => {
    const owner = await signUp(app);
    const other = await signUp(app);
    await testPrisma.membership.create({ data: { organizationId: other.organizationId, userId: owner.userId, role: 'VIEWER' } });
    const racing = await createTestApp(
      {},
      {
        configure: (a) => {
          a.addHook('onRequest', async (request) => {
            if (request.auth) await testPrisma.session.update({ where: { id: request.auth.sessionId }, data: { revokedAt: new Date() } });
          });
        },
      },
    );
    try {
      const response = await racing.inject({
        method: 'POST',
        url: '/api/v1/auth/switch-organization',
        headers: authed(owner.cookie),
        payload: { organizationId: other.organizationId },
      });
      expect(response.statusCode).toBe(401);
      expect(errorResponseSchema.parse(response.json()).error.code).toBe('UNAUTHENTICATED');
      const logout = await racing.inject({ method: 'POST', url: '/api/v1/auth/logout', headers: authed(owner.cookie) });
      expect(logout.statusCode).toBe(204);
    } finally {
      await racing.close();
    }
  });
});
