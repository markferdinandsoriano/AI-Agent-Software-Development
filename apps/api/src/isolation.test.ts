import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentListResponseSchema,
  agentSchema,
  auditLogListResponseSchema,
  createInvitationResponseSchema,
  departmentListResponseSchema,
  memberListResponseSchema,
  projectDetailSchema,
} from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, uniqueEmail } from '../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const config = {
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  systemInstructions: 'x',
  capabilities: [],
  maxTokensPerRun: null,
  dailyCostLimitUsd: null,
};

describe('organization isolation', () => {
  it('never exposes or mutates another organization’s resources', async () => {
    const a = await signUp(app, { organizationName: 'A' });
    const b = await signUp(app, { organizationName: 'B' });

    const aDepartments = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(a.cookie) })).json(),
    ).items;
    const aDepartment = aDepartments[0]!;
    const aAgent = agentSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers: authed(a.cookie),
          payload: { name: 'A agent', role: 'QA', departmentId: aDepartment.id, config },
        })
      ).json(),
    );
    const aInviteeEmail = uniqueEmail('a-invitee');
    const aInvitation = createInvitationResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/invitations',
          headers: authed(a.cookie),
          payload: { email: aInviteeEmail, role: 'VIEWER' },
        })
      ).json(),
    ).invitation;
    const aMembership = await testPrisma.membership.findFirstOrThrow({ where: { organizationId: a.organizationId } });
    const aExecutive = aDepartments.find((d) => d.name === 'Executive Office')!;
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers: authed(a.cookie),
          payload: { name: 'A CEO', role: 'CEO', departmentId: aExecutive.id, config },
        })
      ).statusCode,
    ).toBe(201);
    const aProject = projectDetailSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/projects',
          headers: authed(a.cookie),
          payload: { name: 'A project', brief: 'Secret A brief' },
        })
      ).json(),
    );

    const headers = authed(b.cookie);
    const attempts = [
      { method: 'GET', url: `/api/v1/departments/${aDepartment.id}` },
      { method: 'PATCH', url: `/api/v1/departments/${aDepartment.id}`, payload: { name: 'X' } },
      { method: 'DELETE', url: `/api/v1/departments/${aDepartment.id}` },
      { method: 'GET', url: `/api/v1/agents/${aAgent.id}` },
      { method: 'PATCH', url: `/api/v1/agents/${aAgent.id}`, payload: { enabled: false } },
      { method: 'DELETE', url: `/api/v1/agents/${aAgent.id}` },
      { method: 'GET', url: `/api/v1/agents/${aAgent.id}/config-versions` },
      { method: 'POST', url: `/api/v1/agents/${aAgent.id}/config-versions`, payload: config },
      { method: 'PATCH', url: `/api/v1/members/${aMembership.id}`, payload: { role: 'VIEWER' } },
      { method: 'DELETE', url: `/api/v1/members/${aMembership.id}` },
      { method: 'DELETE', url: `/api/v1/invitations/${aInvitation.id}` },
      { method: 'GET', url: `/api/v1/projects/${aProject.id}` },
    ] as const;
    for (const attempt of attempts) {
      const response = await app.inject({ ...attempt, headers });
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }

    const listings = await Promise.all(
      [
        '/api/v1/departments',
        '/api/v1/agents',
        '/api/v1/members',
        '/api/v1/audit-logs',
        '/api/v1/invitations',
        '/api/v1/projects',
        '/api/v1/overview',
      ].map(
        async (url) => (await app.inject({ method: 'GET', url, headers })).body,
      ),
    );
    const aIds = [
      aDepartment.id,
      aAgent.id,
      aMembership.id,
      aInvitation.id,
      a.userId,
      a.organizationId,
      aProject.id,
      aProject.tasks[0]!.id,
    ];
    for (const body of listings) {
      for (const id of [...aIds, aInviteeEmail, 'Secret A brief']) expect(body).not.toContain(id);
    }

    // Nothing in A changed.
    expect(departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(a.cookie) })).json(),
    ).items).toHaveLength(aDepartments.length);
    expect(agentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/agents', headers: authed(a.cookie) })).json(),
    ).items[0]).toMatchObject({ id: aAgent.id, enabled: true });
    expect(memberListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/members', headers: authed(a.cookie) })).json(),
    ).items[0]?.role).toBe('OWNER');
    const aAudit = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(a.cookie) })).json(),
    );
    expect(aAudit.items.every((entry) => entry.actor === null || entry.actor.id === a.userId)).toBe(true);
  });

  it('rejects cross-organization references inside request bodies and filters', async () => {
    const a = await signUp(app, { organizationName: 'A2' });
    const b = await signUp(app, { organizationName: 'B2' });
    const aDepartment = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(a.cookie) })).json(),
    ).items[0]!;
    const bDepartment = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(b.cookie) })).json(),
    ).items[0]!;
    const headers = authed(b.cookie);
    const bAgent = agentSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers,
          payload: { name: 'B agent', role: 'QA', departmentId: bDepartment.id, config },
        })
      ).json(),
    );

    const attempts = [
      { method: 'POST', url: '/api/v1/agents', payload: { name: 'X', role: 'QA', departmentId: aDepartment.id, config } },
      { method: 'PATCH', url: `/api/v1/agents/${bAgent.id}`, payload: { departmentId: aDepartment.id } },
      { method: 'POST', url: '/api/v1/departments', payload: { name: 'X', parentDepartmentId: aDepartment.id } },
      { method: 'POST', url: '/api/v1/auth/switch-organization', payload: { organizationId: a.organizationId } },
    ] as const;
    for (const attempt of attempts) {
      const response = await app.inject({ ...attempt, headers });
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }

    const filtered = await app.inject({ method: 'GET', url: `/api/v1/agents?departmentId=${aDepartment.id}`, headers });
    expect(filtered.statusCode).toBe(200);
    expect(agentListResponseSchema.parse(filtered.json()).items).toEqual([]);

    // A cursor taken from A's audit log must not leak A's entries through B's endpoint.
    const aPage = auditLogListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=1', headers: authed(a.cookie) })).json(),
    );
    const leakedBodies = (
      await Promise.all(
        [`/api/v1/audit-logs?cursor=${aPage.nextCursor}`, '/api/v1/audit-logs'].map(
          async (url) => (await app.inject({ method: 'GET', url, headers })).body,
        ),
      )
    ).filter((body) => body.includes(a.userId) || body.includes(a.organizationId) || body.includes(aPage.items[0]!.id));
    expect(leakedBodies).toEqual([]);
  });

  it('forbids every mutation for viewers', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const department = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(owner.cookie) })).json(),
    ).items[0]!;
    const membership = await testPrisma.membership.findFirstOrThrow({ where: { userId: viewer.userId } });
    const agent = agentSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/agents',
          headers: authed(owner.cookie),
          payload: { name: 'Owner agent', role: 'QA', departmentId: department.id, config },
        })
      ).json(),
    );
    const invitation = createInvitationResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/invitations',
          headers: authed(owner.cookie),
          payload: { email: uniqueEmail(), role: 'VIEWER' },
        })
      ).json(),
    ).invitation;
    const headers = authed(viewer.cookie);
    const mutations = [
      { method: 'POST', url: '/api/v1/departments', payload: { name: 'X' } },
      { method: 'PATCH', url: `/api/v1/departments/${department.id}`, payload: { name: 'X' } },
      { method: 'DELETE', url: `/api/v1/departments/${department.id}` },
      { method: 'POST', url: '/api/v1/agents', payload: { name: 'X', role: 'QA', departmentId: department.id, config } },
      { method: 'PATCH', url: `/api/v1/agents/${agent.id}`, payload: { enabled: false } },
      { method: 'DELETE', url: `/api/v1/agents/${agent.id}` },
      { method: 'POST', url: `/api/v1/agents/${agent.id}/config-versions`, payload: config },
      { method: 'DELETE', url: `/api/v1/invitations/${invitation.id}` },
      { method: 'GET', url: '/api/v1/invitations' },
      { method: 'PATCH', url: `/api/v1/members/${membership.id}`, payload: { role: 'ADMIN' } },
      { method: 'DELETE', url: `/api/v1/members/${membership.id}` },
      { method: 'POST', url: '/api/v1/invitations', payload: { email: uniqueEmail(), role: 'VIEWER' } },
      { method: 'POST', url: '/api/v1/projects', payload: { name: 'X', brief: 'Y' } },
    ] as const;
    for (const mutation of mutations) {
      const response = await app.inject({ ...mutation, headers });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
    }
  });
});
