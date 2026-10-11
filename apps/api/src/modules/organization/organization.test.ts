import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DEFAULT_QUALITY_POLICY, DEFAULT_RELEASE_POLICY, organizationSettingsSchema } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma } from '../../../test/helpers.ts';

// Phase 6 settings defaults (REQ-13, ADR 0017).
const PHASE6_DEFAULTS = { releasePolicy: DEFAULT_RELEASE_POLICY, maxConcurrentRunsPerProject: 2, maxConcurrentRuns: null };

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
    expect(organizationSettingsSchema.parse(read.json())).toEqual({ dailyCostLimitUsd: null, requirePlanApproval: true, qualityPolicy: DEFAULT_QUALITY_POLICY, ...PHASE6_DEFAULTS });

    const patch = await app.inject({
      method: 'PATCH',
      url: '/api/v1/organization/settings',
      headers: authed(owner.cookie),
      payload: { dailyCostLimitUsd: '12.5', requirePlanApproval: false },
    });
    expect(patch.statusCode, patch.body).toBe(200);
    expect(organizationSettingsSchema.parse(patch.json())).toEqual({ dailyCostLimitUsd: '12.50', requirePlanApproval: false, qualityPolicy: DEFAULT_QUALITY_POLICY, ...PHASE6_DEFAULTS });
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

describe('/organization/settings quality policy (REQ-8, AC-5)', () => {
  const patch = (cookie: string, payload: unknown) =>
    app.inject({ method: 'PATCH', url: '/api/v1/organization/settings', headers: authed(cookie), payload: payload as object });

  it('lets the owner replace the policy once, audited with from/to; the same policy again writes nothing', async () => {
    const owner = await signUp(app);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const next = { ...DEFAULT_QUALITY_POLICY, qaReview: false, blockSeverity: 'critical' as const, maxRemediationRounds: 1 };
    const response = await patch(owner.cookie, { qualityPolicy: next });
    expect(response.statusCode, response.body).toBe(200);
    expect(organizationSettingsSchema.parse(response.json()).qualityPolicy).toEqual(next);
    const audits = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: 'organization.quality_policy_updated' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: owner.userId, targetType: 'organization', targetId: owner.organizationId });
    expect(audits[0]!.metadata).toEqual({ from: DEFAULT_QUALITY_POLICY, to: next });
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'organization.settings_updated' } })).toBe(0);

    expect((await patch(owner.cookie, { qualityPolicy: next })).statusCode).toBe(200);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'organization.quality_policy_updated' } })).toBe(1);
    const read = await app.inject({ method: 'GET', url: '/api/v1/organization/settings', headers: authed(viewer.cookie) });
    expect(organizationSettingsSchema.parse(read.json()).qualityPolicy).toEqual(next);
  });

  it('refuses admins and viewers (403) and invalid policies (400)', async () => {
    const owner = await signUp(app);
    for (const role of ['ADMIN', 'VIEWER'] as const) {
      const session = await createMemberSession(app, owner.organizationId, role);
      expect((await patch(session.cookie, { qualityPolicy: { ...DEFAULT_QUALITY_POLICY, lint: false } })).statusCode).toBe(403);
    }
    for (const qualityPolicy of [
      { ...DEFAULT_QUALITY_POLICY, maxRemediationRounds: 4 },
      { ...DEFAULT_QUALITY_POLICY, maxRemediationRounds: -1 },
      { ...DEFAULT_QUALITY_POLICY, unknown: true },
      { ...DEFAULT_QUALITY_POLICY, blockSeverity: 'severe' },
      { ...DEFAULT_QUALITY_POLICY, v: 2 },
      { lint: false },
    ]) {
      expect((await patch(owner.cookie, { qualityPolicy })).statusCode, JSON.stringify(qualityPolicy)).toBe(400);
    }
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'organization.quality_policy_updated' } })).toBe(0);
  });
});
