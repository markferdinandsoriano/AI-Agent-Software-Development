import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@aico/database';
import { usageResponseSchema, type UsageTotals } from '@aico/shared';
import {
  authed,
  createAgentViaApi,
  createMemberSession,
  createTestApp,
  setOrganization,
  signUp,
  startProject,
  testPrisma,
} from '../../../test/helpers.ts';
import { runProjectWork } from '../../../test/orchestration.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp({ WORKER_DEFAULT_DAILY_LIMIT_USD: '0.01' });
});
afterAll(() => app.close());

const today0 = (iso: string) => `${iso.slice(0, 10)}T00:00:00.000Z`;

function sum(rows: UsageTotals[]) {
  return rows.reduce(
    (acc, row) => ({
      costUsd: acc.costUsd.plus(row.costUsd),
      inputTokens: acc.inputTokens + row.inputTokens,
      outputTokens: acc.outputTokens + row.outputTokens,
      runCount: acc.runCount + row.runCount,
    }),
    { costUsd: new Prisma.Decimal(0), inputTokens: 0, outputTokens: 0, runCount: 0 },
  );
}

describe('GET /usage', () => {
  it('totals today and 30 days with breakdowns that reconcile exactly, plus limits (REQ-24)', async () => {
    const owner = await signUp(app);
    await setOrganization(owner.organizationId, { requirePlanApproval: false, dailyCostLimitUsd: '10.00' });
    const ceo = await createAgentViaApi(app, owner, 'CEO');
    const ba = await createAgentViaApi(app, owner, 'BUSINESS_ANALYST', { dailyCostLimitUsd: null });
    const first = await startProject(app, owner, 'First');
    await runProjectWork(first.id);
    const second = await startProject(app, owner, 'Second');
    await runProjectWork(second.id);
    // An older run and its cost record (10 days ago) count for 30d only.
    const old = await testPrisma.costRecord.findFirstOrThrow({ where: { projectId: first.id, agentId: ceo.id } });
    await testPrisma.$executeRaw`ALTER TABLE "CostRecord" DISABLE TRIGGER USER`;
    try {
      await testPrisma.$executeRaw`UPDATE "CostRecord" SET "createdAt" = now() - interval '10 days' WHERE id = ${old.id}::uuid`;
    } finally {
      await testPrisma.$executeRaw`ALTER TABLE "CostRecord" ENABLE TRIGGER USER`;
    }
    await testPrisma.agentRun.update({ where: { id: old.runId }, data: { createdAt: new Date(Date.now() - 10 * 86_400_000) } });
    // A run blocked before any call (no cost) still counts as a run started today.
    const blocked = await testPrisma.agentRun.findFirstOrThrow({ where: { projectId: second.id, agentId: ceo.id } });
    await testPrisma.agentRun.create({
      data: {
        organizationId: owner.organizationId,
        projectId: second.id,
        taskId: blocked.taskId,
        agentId: ceo.id,
        agentConfigVersionId: blocked.agentConfigVersionId,
        attempt: 99,
        status: 'budget_exceeded',
        idempotencyKey: blocked.idempotencyKey,
        traceId: blocked.traceId,
        model: blocked.model,
        transport: 'fake',
      },
    });

    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const get = async (range: string) => {
      const response = await app.inject({ method: 'GET', url: `/api/v1/usage?range=${range}`, headers: authed(viewer.cookie) });
      expect(response.statusCode, response.body).toBe(200);
      return usageResponseSchema.parse(response.json());
    };
    const month = await get('30d');
    expect(month.totals).toMatchObject({ costUsd: '0.026400', runCount: 5, inputTokens: 6000, outputTokens: 2500 });
    // The 30-day window starts at the beginning of the UTC day 29 days ago.
    expect(month.from).toMatch(/T00:00:00\.000Z$/);
    expect(Date.parse(today0(month.to)) - Date.parse(month.from)).toBe(29 * 86_400_000);
    for (const breakdown of [month.byProject, month.byAgent, month.byDepartment, month.byModel]) {
      const total = sum(breakdown);
      expect(total.costUsd.toFixed(6)).toBe(month.totals.costUsd);
      expect(total.runCount).toBe(month.totals.runCount);
      expect(total.inputTokens).toBe(month.totals.inputTokens);
    }
    expect(month.byProject.map((p) => p.name).sort()).toEqual(['First', 'Second']);
    expect(month.byAgent.find((a) => a.agentId === ceo.id)).toMatchObject({ costUsd: '0.008400', runCount: 3, role: 'CEO', archived: false });
    // An archived agent keeps its history and says so.
    await testPrisma.agent.update({ where: { id: ba.id }, data: { archivedAt: new Date() } });
    const afterArchive = await get('30d');
    expect(afterArchive.byAgent.find((a) => a.agentId === ba.id)).toMatchObject({ archived: true, costUsd: '0.018000' });
    await testPrisma.agent.update({ where: { id: ba.id }, data: { archivedAt: null } });
    expect(month.byDepartment.map((d) => d.name).sort()).toEqual(['Business Analysis', 'Executive Office']);
    expect(month.byModel).toEqual([expect.objectContaining({ model: 'claude-haiku-5-5', costUsd: '0.026400' })]);

    const today = await get('today');
    expect(today.totals).toMatchObject({ costUsd: '0.022200', runCount: 4 });
    expect(today.limits).toMatchObject({
      organizationDailyLimitUsd: '10.00',
      organizationSpentTodayUsd: '0.022200',
      organizationState: 'ok',
      requirePlanApproval: false,
    });
    expect(today.limits.agents.find((a) => a.agentId === ceo.id)).toMatchObject({
      limitUsd: '1.00',
      limitSource: 'agent',
      spentTodayUsd: '0.004200',
      state: 'ok',
    });
    // No own limit: the API reports the worker default (here 0.01, set through WORKER_DEFAULT_DAILY_LIMIT_USD).
    expect(today.limits.agents.find((a) => a.agentId === ba.id)).toMatchObject({
      limitUsd: '0.01',
      limitSource: 'worker_default',
      spentTodayUsd: '0.018000',
      state: 'over',
    });
    expect(today.limits.agents[0]!.agentId).toBe(ba.id);
  });

  it('scopes to the session’s organization and validates the range', async () => {
    const owner = await signUp(app);
    const response = await app.inject({ method: 'GET', url: '/api/v1/usage', headers: authed(owner.cookie) });
    expect(usageResponseSchema.parse(response.json())).toMatchObject({
      range: 'today',
      totals: { costUsd: '0.000000', runCount: 0 },
      byProject: [],
      limits: { organizationDailyLimitUsd: null, requirePlanApproval: true, agents: [] },
    });
    expect((await app.inject({ method: 'GET', url: '/api/v1/usage?range=7d', headers: authed(owner.cookie) })).statusCode).toBe(400);
  });
});
