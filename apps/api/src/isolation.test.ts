import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentListResponseSchema,
  agentSchema,
  auditLogListResponseSchema,
  createInvitationResponseSchema,
  departmentListResponseSchema,
  memberListResponseSchema,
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
    const aInvitation = createInvitationResponseSchema.parse(
      (
        await app.inject({
          method: 'POST',
          url: '/api/v1/invitations',
          headers: authed(a.cookie),
          payload: { email: uniqueEmail(), role: 'VIEWER' },
        })
      ).json(),
    ).invitation;
    const aMembership = await testPrisma.membership.findFirstOrThrow({ where: { organizationId: a.organizationId } });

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
    ] as const;
    for (const attempt of attempts) {
      const response = await app.inject({ ...attempt, headers });
      expect(response.statusCode, `${attempt.method} ${attempt.url}`).toBe(404);
    }

    const listings = await Promise.all(
      ['/api/v1/departments', '/api/v1/agents', '/api/v1/members', '/api/v1/audit-logs', '/api/v1/invitations'].map(
        async (url) => (await app.inject({ method: 'GET', url, headers })).body,
      ),
    );
    const aIds = [aDepartment.id, aAgent.id, aMembership.id, aInvitation.id, a.userId, a.organizationId];
    for (const body of listings) for (const id of aIds) expect(body).not.toContain(id);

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

  it('forbids every mutation for viewers', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const department = departmentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(owner.cookie) })).json(),
    ).items[0]!;
    const membership = await testPrisma.membership.findFirstOrThrow({ where: { userId: viewer.userId } });
    const headers = authed(viewer.cookie);
    const mutations = [
      { method: 'POST', url: '/api/v1/departments', payload: { name: 'X' } },
      { method: 'PATCH', url: `/api/v1/departments/${department.id}`, payload: { name: 'X' } },
      { method: 'DELETE', url: `/api/v1/departments/${department.id}` },
      { method: 'POST', url: '/api/v1/agents', payload: { name: 'X', role: 'QA', departmentId: department.id, config } },
      { method: 'PATCH', url: `/api/v1/members/${membership.id}`, payload: { role: 'ADMIN' } },
      { method: 'DELETE', url: `/api/v1/members/${membership.id}` },
      { method: 'POST', url: '/api/v1/invitations', payload: { email: uniqueEmail(), role: 'VIEWER' } },
    ] as const;
    for (const mutation of mutations) {
      const response = await app.inject({ ...mutation, headers });
      expect(response.statusCode, `${mutation.method} ${mutation.url}`).toBe(403);
    }
  });
});
