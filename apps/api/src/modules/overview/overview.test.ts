import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { auditLogListResponseSchema, overviewResponseSchema } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, uniqueEmail } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

describe('GET /overview', () => {
  it('returns real counts and recent activity for the active organization', async () => {
    const owner = await signUp(app);
    await createMemberSession(app, owner.organizationId, 'VIEWER');
    await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: authed(owner.cookie),
      payload: { email: uniqueEmail(), role: 'ADMIN' },
    });
    const overview = overviewResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/overview', headers: authed(owner.cookie) })).json(),
    );
    expect(overview.counts).toEqual({ departments: 9, agents: 0, enabledAgents: 0, members: 2, pendingInvitations: 1 });
    expect(overview.recentActivity[0]?.action).toBe('invitation.created');
    expect(overview.recentActivity.length).toBeLessThanOrEqual(10);
  });
});

describe('GET /overview agent counts', () => {
  it('excludes archived agents', async () => {
    const owner = await signUp(app);
    const department = await testPrisma.department.findFirstOrThrow({ where: { organizationId: owner.organizationId } });
    const base = { organizationId: owner.organizationId, departmentId: department.id, role: 'QA' as const };
    await testPrisma.agent.create({ data: { ...base, name: 'Active' } });
    await testPrisma.agent.create({ data: { ...base, name: 'Disabled', enabled: false } });
    await testPrisma.agent.create({ data: { ...base, name: 'Archived', archivedAt: new Date() } });
    const overview = overviewResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/overview', headers: authed(owner.cookie) })).json(),
    );
    expect(overview.counts).toMatchObject({ agents: 2, enabledAgents: 1 });
  });
});

describe('GET /audit-logs', () => {
  it('pages through entries newest first', async () => {
    const owner = await signUp(app);
    const first = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=1', headers: authed(owner.cookie) })).json(),
    );
    expect(first.items).toHaveLength(1);
    expect(first.nextCursor).not.toBeNull();
    const second = auditLogListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/audit-logs?limit=1&cursor=${first.nextCursor}`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    // Both entries are written in the signup transaction; UUIDv7 order within one millisecond is not guaranteed.
    expect([first.items[0]?.action, second.items[0]?.action].sort()).toEqual(['organization.created', 'user.signed_up']);
    expect(second.items[0]?.actor?.id).toBe(owner.userId);
    expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
  });
});

describe('viewer metadata allowlist', () => {
  it('shows viewers only non-personal metadata for member and invitation entries, admins everything', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const target = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const membership = await testPrisma.membership.findFirstOrThrow({ where: { userId: target.userId } });
    const headers = authed(owner.cookie);
    await app.inject({ method: 'PATCH', url: `/api/v1/members/${membership.id}`, headers, payload: { role: 'VIEWER' } });
    await app.inject({ method: 'DELETE', url: `/api/v1/members/${membership.id}`, headers });
    const inviteeEmail = uniqueEmail('allow');
    for (let i = 0; i < 2; i += 1) {
      await app.inject({ method: 'POST', url: '/api/v1/invitations', headers, payload: { email: inviteeEmail, role: 'VIEWER' } });
    }
    const list = async (cookie: string) =>
      auditLogListResponseSchema.parse(
        (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(cookie) })).json(),
      ).items;

    const viewerItems = await list(viewer.cookie);
    const memberAndInvitation = viewerItems.filter((e) => e.action.startsWith('member.') || e.action.startsWith('invitation.'));
    expect(memberAndInvitation.map((e) => e.action)).toEqual(
      expect.arrayContaining(['member.role_changed', 'member.removed', 'invitation.created', 'invitation.revoked']),
    );
    const allowed = new Set(['name', 'role', 'from', 'to', 'changedFields', 'enabled', 'departmentId', 'parentDepartmentId', 'version', 'agentId', 'superseded', 'fromOrganizationId']);
    for (const entry of viewerItems) for (const key of Object.keys(entry.metadata)) expect(allowed.has(key), key).toBe(true);
    expect(JSON.stringify(viewerItems)).not.toContain(inviteeEmail);
    expect(viewerItems.find((e) => e.action === 'member.role_changed')?.metadata).toEqual({ from: 'ADMIN', to: 'VIEWER' });

    const ownerItems = await list(owner.cookie);
    expect(ownerItems.find((e) => e.action === 'member.role_changed')?.metadata).toMatchObject({ userId: target.userId });
    expect(ownerItems.find((e) => e.action === 'member.removed')?.metadata).toMatchObject({ email: target.email });
    expect(ownerItems.find((e) => e.action === 'invitation.revoked')?.metadata).toMatchObject({ email: inviteeEmail, superseded: true });
  });
});

describe('viewer access and redaction', () => {
  it('lets viewers read both endpoints without ip or email, while admins see both', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const inviteeEmail = uniqueEmail('invitee');
    const created = await app.inject({
      method: 'POST',
      url: '/api/v1/invitations',
      headers: authed(owner.cookie),
      payload: { email: inviteeEmail, role: 'VIEWER' },
    });
    expect(created.statusCode).toBe(201);

    for (const url of ['/api/v1/overview', '/api/v1/audit-logs?limit=100']) {
      const response = await app.inject({ method: 'GET', url, headers: authed(viewer.cookie) });
      expect(response.statusCode, url).toBe(200);
      expect(response.body).not.toContain(inviteeEmail);
      const entries = url.includes('overview')
        ? overviewResponseSchema.parse(response.json()).recentActivity
        : auditLogListResponseSchema.parse(response.json()).items;
      expect(entries.some((entry) => entry.action === 'invitation.created')).toBe(true);
      expect(entries.every((entry) => entry.ip === null)).toBe(true);
      for (const entry of entries) {
        expect(entry.metadata).not.toHaveProperty('email');
        expect(entry.metadata).not.toHaveProperty('userId');
      }
    }

    const adminEntries = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(admin.cookie) })).json(),
    ).items;
    const invitationEntry = adminEntries.find((entry) => entry.action === 'invitation.created');
    expect(invitationEntry?.metadata).toMatchObject({ email: inviteeEmail });
    expect(invitationEntry?.ip).not.toBeNull();
  });
});
