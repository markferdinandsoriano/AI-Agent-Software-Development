import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { organizationSettingsSchema } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

describe('/organization/settings', () => {
  it('reads for everyone and updates for the owner with an audit row (AC-16)', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const read = await app.inject({ method: 'GET', url: '/api/v1/organization/settings', headers: authed(viewer.cookie) });
    expect(organizationSettingsSchema.parse(read.json())).toEqual({ dailyCostLimitUsd: null, requirePlanApproval: true });

    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/organization/settings',
      headers: authed(owner.cookie),
      payload: { dailyCostLimitUsd: '12.5', requirePlanApproval: false },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(organizationSettingsSchema.parse(patch.json())).toEqual({ dailyCostLimitUsd: '12.50', requirePlanApproval: false });
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: owner.organizationId, action: 'organization.settings_updated' } });
    expect(audit).toMatchObject({ actorUserId: owner.userId, targetType: 'organization', targetId: owner.organizationId });
    expect(audit.metadata).toEqual({
      changedFields: ['dailyCostLimitUsd', 'requirePlanApproval'],
      from: { dailyCostLimitUsd: null, requirePlanApproval: true },
      to: { dailyCostLimitUsd: '12.50', requirePlanApproval: false },
    });

    const clear = await app.inject({ method: 'PATCH', url: '/api/v1/organization/settings', headers: authed(owner.cookie), payload: { dailyCostLimitUsd: null } });
    expect(organizationSettingsSchema.parse(clear.json()).dailyCostLimitUsd).toBeNull();
  });

  it('refuses admins and viewers (403) and invalid amounts (400)', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    for (const session of [admin, viewer]) {
      const response = await app.inject({ method: 'PATCH', url: '/api/v1/organization/settings', headers: authed(session.cookie), payload: { requirePlanApproval: false } });
      expect(response.statusCode).toBe(403);
    }
    for (const payload of [{}, { dailyCostLimitUsd: '1.234' }, { dailyCostLimitUsd: 5 }, { other: true }]) {
      const response = await app.inject({ method: 'PATCH', url: '/api/v1/organization/settings', headers: authed(owner.cookie), payload });
      expect(response.statusCode, JSON.stringify(payload)).toBe(400);
    }
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'organization.settings_updated' } })).toBe(0);
  });
});
