import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  departmentListResponseSchema,
  errorResponseSchema,
  meResponseSchema,
  memberListResponseSchema,
} from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

async function membershipId(organizationId: string, userId: string): Promise<string> {
  return (await testPrisma.membership.findUniqueOrThrow({ where: { userId_organizationId: { userId, organizationId } } })).id;
}
function setRole(actor: TestSession, id: string, role: string) {
  return app.inject({ method: 'PATCH', url: `/api/v1/members/${id}`, headers: authed(actor.cookie), payload: { role } });
}
function remove(actor: TestSession, id: string) {
  return app.inject({ method: 'DELETE', url: `/api/v1/members/${id}`, headers: authed(actor.cookie) });
}

describe('members', () => {
  it('lists members with their roles', async () => {
    const owner = await signUp(app);
    await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await app.inject({ method: 'GET', url: '/api/v1/members', headers: authed(owner.cookie) });
    const { items } = memberListResponseSchema.parse(response.json());
    expect(items.map((m) => m.role)).toEqual(['OWNER', 'VIEWER']);
  });

  it('lets admins change non-owner roles but not grant or revoke owner', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const viewerMembership = await membershipId(owner.organizationId, viewer.userId);
    expect((await setRole(admin, viewerMembership, 'ADMIN')).statusCode).toBe(200);
    expect((await setRole(admin, viewerMembership, 'OWNER')).statusCode).toBe(403);
    const ownerMembership = await membershipId(owner.organizationId, owner.userId);
    expect((await setRole(admin, ownerMembership, 'VIEWER')).statusCode).toBe(403);
    expect((await remove(admin, ownerMembership)).statusCode).toBe(403);
    expect((await setRole(owner, viewerMembership, 'OWNER')).statusCode).toBe(200);
  });

  it('protects the last owner', async () => {
    const owner = await signUp(app);
    const ownerMembership = await membershipId(owner.organizationId, owner.userId);
    const demote = await setRole(owner, ownerMembership, 'ADMIN');
    expect(demote.statusCode).toBe(409);
    expect(errorResponseSchema.parse(demote.json()).error.message).toMatch(/at least one owner/);
    expect((await remove(owner, ownerMembership)).statusCode).toBe(409);

    const coOwner = await createMemberSession(app, owner.organizationId, 'OWNER');
    expect((await setRole(coOwner, ownerMembership, 'ADMIN')).statusCode).toBe(200);
  });

  it('forbids viewers from changing roles', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await setRole(viewer, await membershipId(owner.organizationId, viewer.userId), 'ADMIN')).statusCode).toBe(403);
  });

  it('returns 404 for memberships in other organizations', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const foreign = await membershipId(stranger.organizationId, stranger.userId);
    expect((await setRole(owner, foreign, 'VIEWER')).statusCode).toBe(404);
    expect((await remove(owner, foreign)).statusCode).toBe(404);
  });

  it('cuts off a removed member who has no other organization', async () => {
    const owner = await signUp(app);
    const member = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await remove(owner, await membershipId(owner.organizationId, member.userId))).statusCode).toBe(204);
    const response = await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(member.cookie) });
    expect(response.statusCode).toBe(403);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('NO_ORGANIZATION');
  });

  it('falls back to the remaining organization for a removed member', async () => {
    const orgA = await signUp(app, { organizationName: 'A' });
    const member = await signUp(app, { organizationName: 'B' });
    await testPrisma.membership.create({ data: { organizationId: orgA.organizationId, userId: member.userId, role: 'ADMIN' } });
    await app.inject({
      method: 'POST',
      url: '/api/v1/auth/switch-organization',
      headers: authed(member.cookie),
      payload: { organizationId: orgA.organizationId },
    });
    await remove(orgA, await membershipId(orgA.organizationId, member.userId));

    const me = meResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/auth/me', headers: authed(member.cookie) })).json(),
    );
    expect(me.activeOrganization?.organizationId).toBe(member.organizationId);
    const departments = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(member.cookie) })).json(),
    );
    const orgADepartmentIds = (
      await testPrisma.department.findMany({ where: { organizationId: orgA.organizationId }, select: { id: true } })
    ).map((d) => d.id);
    expect(departments.items.some((d) => orgADepartmentIds.includes(d.id))).toBe(false);
  });

  it('keeps an owner when two owners demote or remove each other concurrently', async () => {
    for (const mode of ['demote', 'remove']) {
      for (let round = 0; round < 5; round++) {
        const a = await signUp(app);
        const b = await createMemberSession(app, a.organizationId, 'OWNER');
        const [idA, idB] = await Promise.all([
          membershipId(a.organizationId, a.userId),
          membershipId(a.organizationId, b.userId),
        ]);
        const act = (actor: TestSession, id: string) => (mode === 'demote' ? setRole(actor, id, 'ADMIN') : remove(actor, id));
        const results = await Promise.all([act(a, idB), act(b, idA)]);
        const ok = mode === 'demote' ? 200 : 204;
        // The loser is rejected either by the last-owner guard (409) or, once the winner has demoted/removed
        // them, by the fresh actor-role check (403). Never both succeed, never a 500.
        const codes = results.map((r) => r.statusCode);
        expect(codes.filter((c) => c === ok)).toHaveLength(1);
        expect(codes.filter((c) => c === 403 || c === 409)).toHaveLength(1);
        expect(await testPrisma.membership.count({ where: { organizationId: a.organizationId, role: 'OWNER' } })).toBe(1);
      }
    }
  });

  it('uses the actor role from the database, not the session', async () => {
    const owner = await signUp(app);
    const coOwner = await createMemberSession(app, owner.organizationId, 'OWNER');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    await testPrisma.membership.updateMany({
      where: { userId: coOwner.userId, organizationId: owner.organizationId },
      data: { role: 'ADMIN' },
    });
    const viewerMembership = await membershipId(owner.organizationId, viewer.userId);
    expect((await setRole(coOwner, viewerMembership, 'OWNER')).statusCode).toBe(403);
    expect((await remove(coOwner, await membershipId(owner.organizationId, owner.userId))).statusCode).toBe(403);
  });
});

describe('member change edge cases', () => {
  it('writes nothing when the role is unchanged', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const id = await membershipId(owner.organizationId, admin.userId);
    const before = await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'member.role_changed' } });
    const row = await testPrisma.membership.findUniqueOrThrow({ where: { id } });
    const response = await setRole(owner, id, 'ADMIN');
    expect(response.statusCode).toBe(200);
    expect(response.json()).toMatchObject({ id, role: 'ADMIN' });
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'member.role_changed' } })).toBe(before);
    expect(await testPrisma.membership.findUniqueOrThrow({ where: { id } })).toEqual(row);
  });

  it('revokes the removed member’s pending invitations and audits each one', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const invite = async (email: string, cookie: string) => {
      const response = await app.inject({
        method: 'POST',
        url: '/api/v1/invitations',
        headers: authed(cookie),
        payload: { email, role: 'VIEWER' },
      });
      expect(response.statusCode).toBe(201);
      return (response.json() as { acceptPath: string }).acceptPath.replace('/invite/', '');
    };
    const emailA = `a-${admin.userId}@example.com`;
    const emailB = `b-${admin.userId}@example.com`;
    const emailOwner = `o-${admin.userId}@example.com`;
    const tokenA = await invite(emailA, admin.cookie);
    await invite(emailB, admin.cookie);
    const ownerToken = await invite(emailOwner, owner.cookie);

    expect((await remove(owner, await membershipId(owner.organizationId, admin.userId))).statusCode).toBe(204);

    const accept = (token: string) =>
      app.inject({
        method: 'POST',
        url: '/api/v1/invitations/accept',
        headers: { 'x-requested-with': 'ai-company-web' },
        payload: { token, name: 'Late', password: 'correct horse battery staple' },
      });
    expect((await accept(tokenA)).statusCode).toBe(410);
    expect((await accept(ownerToken)).statusCode).toBe(200);

    const revoked = await testPrisma.auditLog.findMany({
      where: { organizationId: owner.organizationId, action: 'invitation.revoked' },
    });
    expect(revoked).toHaveLength(2);
    for (const entry of revoked) {
      expect(entry.actorUserId).toBe(owner.userId);
      expect(entry.metadata).toMatchObject({ superseded: false });
    }
    expect(await testPrisma.invitation.count({ where: { invitedById: admin.userId, revokedAt: null } })).toBe(0);
  });
});
