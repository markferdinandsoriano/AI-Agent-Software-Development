import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  acceptInvitationResponseSchema,
  createInvitationResponseSchema,
  errorResponseSchema,
  invitationListResponseSchema,
  invitationLookupResponseSchema,
  meResponseSchema,
} from '@aico/shared';
import {
  authed,
  CLIENT_HEADERS,
  createMemberSession,
  createTestApp,
  sessionCookie,
  signUp,
  TEST_PASSWORD,
  testPrisma,
  type TestSession,
  uniqueEmail,
} from '../../../test/helpers.ts';
import { hashToken } from '../auth/tokens.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

async function invite(actor: TestSession, email: string, role = 'ADMIN') {
  return app.inject({ method: 'POST', url: '/api/v1/invitations', headers: authed(actor.cookie), payload: { email, role } });
}
async function inviteToken(actor: TestSession, email: string, role = 'ADMIN'): Promise<string> {
  const response = await invite(actor, email, role);
  expect(response.statusCode).toBe(201);
  return createInvitationResponseSchema.parse(response.json()).acceptPath.replace('/invite/', '');
}
function accept(payload: Record<string, unknown>, cookie?: string) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/invitations/accept',
    headers: cookie ? authed(cookie) : CLIENT_HEADERS,
    payload,
  });
}
const codeOf = (body: unknown) => errorResponseSchema.parse(body).error.code;

describe('invitations', () => {
  it('creates a pending invitation, normalising the email and storing only a token hash', async () => {
    const owner = await signUp(app);
    const email = uniqueEmail('invitee');
    const token = await inviteToken(owner, `  ${email.toUpperCase()} `);
    const list = invitationListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/invitations', headers: authed(owner.cookie) })).json(),
    );
    expect(list.items[0]).toMatchObject({ email, role: 'ADMIN', status: 'PENDING' });
    const stored = await testPrisma.invitation.findFirstOrThrow({ where: { organizationId: owner.organizationId } });
    expect(stored.tokenHash).toBe(hashToken(token));
  });

  it('only lets owners invite owners', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await invite(admin, uniqueEmail(), 'OWNER')).statusCode).toBe(403);
    expect((await invite(owner, uniqueEmail(), 'OWNER')).statusCode).toBe(201);
  });

  it('rejects inviting an existing member', async () => {
    const owner = await signUp(app);
    expect((await invite(owner, owner.email)).statusCode).toBe(409);
  });

  it('forbids viewers from managing invitations', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await app.inject({ method: 'GET', url: '/api/v1/invitations', headers: authed(viewer.cookie) })).statusCode).toBe(403);
    expect((await invite(viewer, uniqueEmail())).statusCode).toBe(403);
  });

  it('lets a new person look up and accept an invitation by creating an account', async () => {
    const owner = await signUp(app, { organizationName: 'Invite Co' });
    const email = uniqueEmail('new');
    const token = await inviteToken(owner, email, 'VIEWER');

    const lookup = invitationLookupResponseSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${token}` })).json(),
    );
    expect(lookup).toEqual({ organizationName: 'Invite Co', email, role: 'VIEWER', status: 'PENDING', accountExists: false });

    const missingPassword = await accept({ token, name: 'New Person' });
    expect(missingPassword.statusCode).toBe(400);

    const accepted = await accept({ token, name: 'New Person', password: TEST_PASSWORD });
    expect(accepted.statusCode).toBe(200);
    expect(acceptInvitationResponseSchema.parse(accepted.json()).organizationId).toBe(owner.organizationId);
    const me = meResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: sessionCookie(accepted) } })).json(),
    );
    expect(me.activeOrganization).toMatchObject({ organizationId: owner.organizationId, role: 'VIEWER' });

    const reused = await accept({ token, name: 'Again', password: TEST_PASSWORD });
    expect(reused.statusCode).toBe(410);
    expect(codeOf(reused.json())).toBe('INVITATION_INVALID');
  });

  it('requires an existing account holder to sign in, then accepts with their session', async () => {
    const owner = await signUp(app);
    const existing = await signUp(app, { organizationName: 'Their Own Org' });
    const token = await inviteToken(owner, existing.email.toUpperCase());

    const anonymous = await accept({ token, name: 'X', password: TEST_PASSWORD });
    expect(anonymous.statusCode).toBe(401);
    expect(codeOf(anonymous.json())).toBe('LOGIN_REQUIRED');

    const signedIn = await accept({ token }, existing.cookie);
    expect(signedIn.statusCode).toBe(200);
    const me = meResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: { cookie: existing.cookie } })).json(),
    );
    expect(me.activeOrganization?.organizationId).toBe(owner.organizationId);
    expect(me.memberships).toHaveLength(2);
  });

  it('rejects acceptance by a signed-in user with a different email', async () => {
    const owner = await signUp(app);
    const other = await signUp(app);
    const token = await inviteToken(owner, uniqueEmail('intended'));
    const response = await accept({ token }, other.cookie);
    expect(response.statusCode).toBe(403);
    expect(codeOf(response.json())).toBe('INVITE_EMAIL_MISMATCH');
  });

  it('treats expired and revoked invitations as invalid', async () => {
    const owner = await signUp(app);
    const expiredToken = await inviteToken(owner, uniqueEmail('late'));
    await testPrisma.invitation.update({
      where: { tokenHash: hashToken(expiredToken) },
      data: { expiresAt: new Date(Date.now() - 1000) },
    });
    const lookup = invitationLookupResponseSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${expiredToken}` })).json(),
    );
    expect(lookup.status).toBe('EXPIRED');
    expect((await accept({ token: expiredToken, name: 'L', password: TEST_PASSWORD })).statusCode).toBe(410);

    const revokedToken = await inviteToken(owner, uniqueEmail('revoked'));
    const invitation = await testPrisma.invitation.findUniqueOrThrow({ where: { tokenHash: hashToken(revokedToken) } });
    const revoke = () =>
      app.inject({ method: 'DELETE', url: `/api/v1/invitations/${invitation.id}`, headers: authed(owner.cookie) });
    expect((await revoke()).statusCode).toBe(204);
    expect((await revoke()).statusCode).toBe(409);
    expect((await accept({ token: revokedToken, name: 'R', password: TEST_PASSWORD })).statusCode).toBe(410);
  });

  it('treats differently-cased invitation emails as the same address', async () => {
    const owner = await signUp(app);
    const existing = await signUp(app);
    const token = await inviteToken(owner, `  ${existing.email.toUpperCase()} `);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: CLIENT_HEADERS,
      payload: { email: existing.email, password: TEST_PASSWORD },
    });
    expect(login.statusCode).toBe(200);
    const response = await accept({ token }, sessionCookie(login));
    expect(response.statusCode).toBe(200);
  });

  it('creates exactly one account when the same token is accepted concurrently', async () => {
    const owner = await signUp(app);
    const email = uniqueEmail('racer');
    const token = await inviteToken(owner, email, 'VIEWER');
    const responses = await Promise.all(
      [1, 2, 3].map(() => accept({ token, name: 'Racer', password: TEST_PASSWORD })),
    );
    const statuses = responses.map((r) => r.statusCode).sort();
    expect(statuses.filter((s) => s === 200)).toHaveLength(1);
    expect(statuses).toEqual([200, 410, 410]);
    expect(await testPrisma.user.count({ where: { email } })).toBe(1);
    expect(
      await testPrisma.membership.count({ where: { organizationId: owner.organizationId, user: { email } } }),
    ).toBe(1);
  });

  it('lets only one of several concurrent signed-in accepts succeed', async () => {
    const owner = await signUp(app);
    const existing = await signUp(app);
    const token = await inviteToken(owner, existing.email);
    const responses = await Promise.all([1, 2, 3].map(() => accept({ token }, existing.cookie)));
    expect(responses.map((r) => r.statusCode).sort()).toEqual([200, 410, 410]);
    expect(
      await testPrisma.membership.count({ where: { organizationId: owner.organizationId, userId: existing.userId } }),
    ).toBe(1);
  });

  it('supersedes a pending invitation, revoking the old link and auditing it', async () => {
    const owner = await signUp(app);
    const email = uniqueEmail('again');
    const oldToken = await inviteToken(owner, email);
    const newToken = await inviteToken(owner, email);
    const lookup = invitationLookupResponseSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${oldToken}` })).json(),
    );
    expect(lookup.status).toBe('REVOKED');
    expect((await accept({ token: oldToken, name: 'Old', password: TEST_PASSWORD })).statusCode).toBe(410);
    const old = await testPrisma.invitation.findUniqueOrThrow({ where: { tokenHash: hashToken(oldToken) } });
    const audit = await testPrisma.auditLog.findFirstOrThrow({
      where: { organizationId: owner.organizationId, action: 'invitation.revoked', targetId: old.id },
    });
    expect(audit.metadata).toEqual({ email, superseded: true });
    expect((await accept({ token: newToken, name: 'New', password: TEST_PASSWORD })).statusCode).toBe(200);
  });

  it('allows re-inviting a member after they were removed', async () => {
    const owner = await signUp(app);
    const email = uniqueEmail('boomerang');
    const first = await accept({ token: await inviteToken(owner, email, 'VIEWER'), name: 'B', password: TEST_PASSWORD });
    expect(first.statusCode).toBe(200);
    const user = await testPrisma.user.findUniqueOrThrow({ where: { email } });
    const membership = await testPrisma.membership.findFirstOrThrow({
      where: { userId: user.id, organizationId: owner.organizationId },
    });
    const removed = await app.inject({
      method: 'DELETE',
      url: `/api/v1/members/${membership.id}`,
      headers: authed(owner.cookie),
    });
    expect(removed.statusCode).toBe(204);
    const login = await app.inject({
      method: 'POST',
      url: '/api/v1/auth/login',
      headers: CLIENT_HEADERS,
      payload: { email, password: TEST_PASSWORD },
    });
    const again = await accept({ token: await inviteToken(owner, email, 'ADMIN') }, sessionCookie(login));
    expect(again.statusCode).toBe(200);
  });

  it('requires an owner to revoke or supersede an owner invitation', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const email = uniqueEmail('ownerinv');
    const token = await inviteToken(owner, email, 'OWNER');
    const row = await testPrisma.invitation.findUniqueOrThrow({ where: { tokenHash: hashToken(token) } });
    const revoke = await app.inject({ method: 'DELETE', url: `/api/v1/invitations/${row.id}`, headers: authed(admin.cookie) });
    expect(revoke.statusCode).toBe(403);
    expect((await invite(admin, email, 'VIEWER')).statusCode).toBe(403);
    const still = invitationLookupResponseSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${token}` })).json(),
    );
    expect(still.status).toBe('PENDING');
    expect(
      (await app.inject({ method: 'DELETE', url: `/api/v1/invitations/${row.id}`, headers: authed(owner.cookie) })).statusCode,
    ).toBe(204);
  });

  it('uses the actor role from the database, not the session, when inviting owners', async () => {
    const owner = await signUp(app);
    const coOwner = await createMemberSession(app, owner.organizationId, 'OWNER');
    await testPrisma.membership.updateMany({
      where: { userId: coOwner.userId, organizationId: owner.organizationId },
      data: { role: 'ADMIN' },
    });
    expect((await invite(coOwner, uniqueEmail(), 'OWNER')).statusCode).toBe(403);
    expect((await invite(coOwner, uniqueEmail(), 'VIEWER')).statusCode).toBe(201);
  });

  it('never writes the invitation token to request logs', async () => {
    const lines: string[] = [];
    const stream = new Writable({
      write(chunk, _encoding, callback) {
        lines.push(String(chunk));
        callback();
      },
    });
    const logged = await createTestApp({ LOG_LEVEL: 'info' }, { logStream: stream });
    try {
      const owner = await signUp(logged);
      const response = await logged.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: authed(owner.cookie),
        payload: { email: uniqueEmail(), role: 'VIEWER' },
      });
      const token = createInvitationResponseSchema.parse(response.json()).acceptPath.replace('/invite/', '');
      await logged.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${token}?next=${token}` });
      await logged.inject({ method: 'POST', url: '/api/v1/invitations/accept', headers: CLIENT_HEADERS, payload: { token } });
      const output = lines.join('');
      expect(output).toContain('/api/v1/invitations/lookup/[redacted]');
      expect(output).not.toContain(token);
    } finally {
      await logged.close();
    }
  });

  it('returns 404 for an unknown token lookup', async () => {
    const response = await app.inject({ method: 'GET', url: `/api/v1/invitations/lookup/${'x'.repeat(43)}` });
    expect(response.statusCode).toBe(404);
  });
});

describe('invitation audit coverage', () => {
  it('audits acceptance', async () => {
    const owner = await signUp(app);
    const email = uniqueEmail('audited');
    const response = await accept({ token: await inviteToken(owner, email, 'VIEWER'), name: 'A', password: TEST_PASSWORD });
    expect(response.statusCode).toBe(200);
    const user = await testPrisma.user.findUniqueOrThrow({ where: { email } });
    const entries = await testPrisma.auditLog.findMany({
      where: { organizationId: owner.organizationId, action: 'invitation.accepted' },
    });
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({ actorUserId: user.id, metadata: { email, role: 'VIEWER' } });
  });
});
