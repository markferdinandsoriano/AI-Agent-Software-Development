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
});
