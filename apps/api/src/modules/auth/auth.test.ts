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
import { hashToken } from './tokens.ts';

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
