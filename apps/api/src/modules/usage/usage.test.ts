import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { Prisma } from '@aico/database';
import { errorResponseSchema, projectDetailSchema, taskListResponseSchema, usageResponseSchema, usageSubscriptionsResponseSchema, type UsageTotals } from '@aico/shared';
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
  app = await createTestApp();
});
afterAll(() => app.close());
// The window table is host-scoped and shared with every test file running in parallel: these tests write `openai` rows
// freely (no other file runs Codex agents) and never an exhausted `anthropic` row, and remove what they wrote.
afterEach(async () => {
  await testPrisma.providerUsageWindow.deleteMany({ where: { provider: 'openai' } });
});

const today0 = (iso: string) => `${iso.slice(0, 10)}T00:00:00.000Z`;

function sum(rows: UsageTotals[]) {
  return rows.reduce(
    (acc, row) => ({
      cost: acc.cost.plus(row.apiEquivalentCostUsd ?? 0),
      inputTokens: acc.inputTokens + row.inputTokens,
      outputTokens: acc.outputTokens + row.outputTokens,
      totalTokens: acc.totalTokens + row.totalTokens,
      runCount: acc.runCount + row.runCount,
    }),
    { cost: new Prisma.Decimal(0), inputTokens: 0, outputTokens: 0, totalTokens: 0, runCount: 0 },
  );
}

/** A finished Codex run of `agentId` with one call that reported no cost (Codex reports none). */
async function codexRun(input: { organizationId: string; projectId: string; agentId: string; tokens: number }) {
  const agent = await testPrisma.agent.findUniqueOrThrow({ where: { id: input.agentId } });
  const task = await testPrisma.task.findFirstOrThrow({ where: { projectId: input.projectId } });
  const run = await testPrisma.agentRun.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: task.id,
      agentId: input.agentId,
      agentConfigVersionId: agent.currentConfigVersionId!,
      attempt: 500 + Math.floor(Math.random() * 10_000),
      status: 'succeeded',
      idempotencyKey: `task:${task.id}`,
      traceId: '0'.repeat(31) + '2',
      model: 'gpt-5.6-terra',
      transport: 'codex-cli',
      provider: 'openai',
    },
  });
  await testPrisma.costRecord.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      taskId: task.id,
      runId: run.id,
      agentId: input.agentId,
      agentConfigVersionId: agent.currentConfigVersionId!,
      provider: 'openai',
      model: 'gpt-5.6-terra',
      transport: 'codex-cli',
      inputTokens: input.tokens,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: null,
      costSource: 'transport_reported',
    },
  });
  return run;
}

describe('GET /usage', () => {
  it('totals today and 30 days with breakdowns that reconcile exactly, by provider and model, without limits (REQ-37, AC-28)', async () => {
    const owner = await signUp(app);
    await setOrganization(owner.organizationId, { requirePlanApproval: false });
    const ceo = await createAgentViaApi(app, owner, 'CEO');
    const ba = await createAgentViaApi(app, owner, 'BUSINESS_ANALYST');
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
    // A run with no call (no cost) still counts as a run started today.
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
    // A Codex agent's run: tokens, no cost.
    const codex = await createAgentViaApi(app, owner, 'PRODUCT_MANAGER', { provider: 'openai', model: 'gpt-5.6-terra' });
    await codexRun({ organizationId: owner.organizationId, projectId: second.id, agentId: codex.id, tokens: 50_000 });
    // The CEO has one call that reported no cost: its group is partial.
    const ceoRecord = await testPrisma.costRecord.findFirstOrThrow({ where: { projectId: second.id, agentId: ceo.id } });
    const { id: _id, createdAt: _createdAt, ...copy } = ceoRecord;
    await testPrisma.costRecord.create({ data: { ...copy, costUsd: null, inputTokens: 10, outputTokens: 0 } });

    // Another organization's usage never shows (isolation).
    const other = await signUp(app);
    await setOrganization(other.organizationId, { requirePlanApproval: false });
    await createAgentViaApi(app, other, 'CEO');
    await createAgentViaApi(app, other, 'BUSINESS_ANALYST');
    await runProjectWork((await startProject(app, other, 'Elsewhere')).id);

    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const get = async (range: string) => {
      const response = await app.inject({ method: 'GET', url: `/api/v1/usage?range=${range}`, headers: authed(viewer.cookie) });
      expect(response.statusCode, response.body).toBe(200);
      expect(response.json()).not.toHaveProperty('limits');
      return usageResponseSchema.parse(response.json());
    };
    const month = await get('30d');
    expect(month.totals).toMatchObject({ apiEquivalentCostUsd: '0.026400', costPartial: true, runCount: 6, inputTokens: 56_010, outputTokens: 2500 });
    expect(month.totals.totalTokens).toBe(56_010 + 2500);
    expect(month.from).toMatch(/T00:00:00\.000Z$/);
    expect(Date.parse(today0(month.to)) - Date.parse(month.from)).toBe(29 * 86_400_000);
    for (const breakdown of [month.byProject, month.byAgent, month.byDepartment, month.byProvider, month.byModel]) {
      const total = sum(breakdown);
      expect(total.cost.toFixed(6)).toBe(month.totals.apiEquivalentCostUsd);
      expect(total.runCount).toBe(month.totals.runCount);
      expect(total.inputTokens).toBe(month.totals.inputTokens);
      expect(total.totalTokens).toBe(month.totals.totalTokens);
      // Sorted by total tokens, descending (never by cost).
      expect(breakdown.map((r) => r.totalTokens)).toEqual([...breakdown.map((r) => r.totalTokens)].sort((a, b) => b - a));
    }
    expect(month.byProject.map((p) => p.name).sort()).toEqual(['First', 'Second']);
    expect(month.byProvider).toEqual([
      expect.objectContaining({ provider: 'openai', apiEquivalentCostUsd: null, costPartial: false, runCount: 1, inputTokens: 50_000 }),
      expect.objectContaining({ provider: 'anthropic', apiEquivalentCostUsd: '0.026400', costPartial: true, runCount: 5 }),
    ]);
    expect(month.byModel).toEqual([
      expect.objectContaining({ provider: 'openai', model: 'gpt-5.6-terra', apiEquivalentCostUsd: null }),
      expect.objectContaining({ provider: 'anthropic', model: 'claude-haiku-5-5', apiEquivalentCostUsd: '0.026400' }),
    ]);
    expect(month.byAgent.find((a) => a.agentId === ceo.id)).toMatchObject({ apiEquivalentCostUsd: '0.008400', costPartial: true, runCount: 3, role: 'CEO', archived: false });
    expect(month.byAgent.find((a) => a.agentId === codex.id)).toMatchObject({ apiEquivalentCostUsd: null, costPartial: false });
    expect(month.transports).toEqual(['codex-cli', 'fake']);
    // An archived agent keeps its history and says so.
    await testPrisma.agent.update({ where: { id: ba.id }, data: { archivedAt: new Date() } });
    const afterArchive = await get('30d');
    expect(afterArchive.byAgent.find((a) => a.agentId === ba.id)).toMatchObject({ archived: true, apiEquivalentCostUsd: '0.018000' });

    const today = await get('today');
    expect(today.totals).toMatchObject({ apiEquivalentCostUsd: '0.022200', runCount: 5 });
  });

  it('reports a range with no runs as zeros with no cost, and validates the range', async () => {
    const owner = await signUp(app);
    const response = await app.inject({ method: 'GET', url: '/api/v1/usage', headers: authed(owner.cookie) });
    expect(usageResponseSchema.parse(response.json())).toMatchObject({
      range: 'today',
      totals: { apiEquivalentCostUsd: null, costPartial: false, totalTokens: 0, runCount: 0 },
      byProject: [],
      byProvider: [],
      transports: [],
    });
    expect((await app.inject({ method: 'GET', url: '/api/v1/usage?range=7d', headers: authed(owner.cookie) })).statusCode).toBe(400);
  });
});

describe('GET /usage/subscriptions (REQ-36, AC-27, AC-44)', () => {
  const inHours = (h: number) => new Date(Date.now() + h * 3_600_000);
  const get = (cookie: string) => app.inject({ method: 'GET', url: '/api/v1/usage/subscriptions', headers: authed(cookie) });

  it('serves Owners and Admins, refuses Viewers with 403, and shows only providers of this organization’s non-archived agents', async () => {
    const owner = await signUp(app);
    await createAgentViaApi(app, owner, 'CEO');
    const archivedCodex = await createAgentViaApi(app, owner, 'BUSINESS_ANALYST', { provider: 'openai', model: 'gpt-5.6-terra' });
    await testPrisma.agent.update({ where: { id: archivedCodex.id }, data: { archivedAt: new Date() } });
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');

    const ownerView = await get(owner.cookie);
    expect(ownerView.statusCode, ownerView.body).toBe(200);
    expect(usageSubscriptionsResponseSchema.parse(ownerView.json()).providers.map((p) => p.provider)).toEqual(['anthropic']);
    expect((await get(admin.cookie)).statusCode).toBe(200);
    const refused = await get(viewer.cookie);
    expect(refused.statusCode).toBe(403);
    expect(errorResponseSchema.parse(refused.json()).error.code).toBe('FORBIDDEN');

    // An organization without agents sees no card.
    const empty = await signUp(app);
    const dbNow = async () => (await testPrisma.$queryRaw<{ now: Date }[]>`SELECT clock_timestamp() AS now`)[0]!.now.getTime();
    const before = await dbNow();
    const emptyView = usageSubscriptionsResponseSchema.parse((await get(empty.cookie)).json());
    const after = await dbNow();
    expect(emptyView.providers).toEqual([]);
    // CR-8: `now` is the database clock even with no provider in use.
    expect(new Date(emptyView.now).getTime()).toBeGreaterThanOrEqual(before);
    expect(new Date(emptyView.now).getTime()).toBeLessThanOrEqual(after);
  });

  it('shows no data, a populated window, a stale one and an exhausted provider; the host’s rows for every organization', async () => {
    const owner = await signUp(app);
    await createAgentViaApi(app, owner, 'CEO');
    await createAgentViaApi(app, owner, 'BUSINESS_ANALYST', { provider: 'openai', model: 'gpt-5.6-terra' });

    // No observation yet for Codex: windows null (the "No data yet" state).
    let body = usageSubscriptionsResponseSchema.parse((await get(owner.cookie)).json());
    expect(body.providers.find((p) => p.provider === 'openai')).toEqual({ provider: 'openai', windows: null, status: null, observedAt: null, exhaustedUntil: null, cliVersion: null });

    const observedAt = new Date();
    await testPrisma.providerUsageWindow.createMany({
      data: [
        { provider: 'openai', window: 'five_hour', utilization: '1.0400', resetsAt: inHours(2), status: null, limited: false, source: 'event', observedAt, cliVersion: '0.154.0' },
        // A weekly window whose reset passed since the observation (stale).
        { provider: 'openai', window: 'seven_day', utilization: '0.6100', resetsAt: inHours(-1), status: null, limited: false, source: 'event', observedAt: new Date(observedAt.getTime() - 60_000), cliVersion: '0.154.0' },
      ],
    });
    body = usageSubscriptionsResponseSchema.parse((await get(owner.cookie)).json());
    const codex = body.providers.find((p) => p.provider === 'openai');
    expect(codex).toMatchObject({ status: null, cliVersion: '0.154.0', observedAt: observedAt.toISOString() });
    expect(codex?.windows?.five_hour).toMatchObject({ window: 'five_hour', utilization: 1.04, limited: false, source: 'event' });
    expect(Date.parse(codex!.windows!.seven_day!.resetsAt)).toBeLessThan(Date.parse(body.now));
    expect(Date.parse(codex!.exhaustedUntil!)).toBe(Date.parse(codex!.windows!.five_hour!.resetsAt));
    // Only stored fields leave the API: no account, plan or credit data (REQ-56).
    expect(Object.keys(codex!).sort()).toEqual(['cliVersion', 'exhaustedUntil', 'observedAt', 'provider', 'status', 'windows']);
    expect(Object.keys(codex!.windows!.five_hour!).sort()).toEqual(['limitType', 'limited', 'observedAt', 'resetsAt', 'source', 'status', 'utilization', 'window']);

    // The same host rows reach another organization, but only for the providers its own agents use (Q5).
    const other = await signUp(app);
    await createAgentViaApi(app, other, 'CEO', { provider: 'openai', model: 'gpt-5.6-terra' });
    const otherBody = usageSubscriptionsResponseSchema.parse((await get(other.cookie)).json());
    expect(otherBody.providers.map((p) => p.provider)).toEqual(['openai']);
    expect(otherBody.providers[0]?.windows?.five_hour?.utilization).toBe(1.04);
  });

  it('treats a provider that refused calls as exhausted even under 100%, and allowed_warning as not exhausted (R1)', async () => {
    const owner = await signUp(app);
    await createAgentViaApi(app, owner, 'CEO', { provider: 'openai', model: 'gpt-5.6-terra' });
    await testPrisma.providerUsageWindow.create({
      data: { provider: 'openai', window: 'five_hour', utilization: '0.9500', resetsAt: inHours(1), status: 'allowed_warning', limited: false, source: 'event', observedAt: new Date(), cliVersion: null },
    });
    expect(usageSubscriptionsResponseSchema.parse((await get(owner.cookie)).json()).providers[0]?.exhaustedUntil).toBeNull();
    await testPrisma.providerUsageWindow.updateMany({ where: { provider: 'openai' }, data: { limited: true, limitType: 'gpt-5.6-terra', source: 'error' } });
    const card = usageSubscriptionsResponseSchema.parse((await get(owner.cookie)).json()).providers[0];
    expect(card?.exhaustedUntil).not.toBeNull();
    expect(card?.windows?.five_hour).toMatchObject({ limited: true, limitType: 'gpt-5.6-terra', source: 'error' });
  });
});

/**
 * REQ-51, AC-40. Kept in this file with the other window-writing tests: the window rows are host-scoped, so tests that
 * write them must not run in parallel files.
 */
describe('what a queued task waits for (REQ-51, AC-40)', () => {
  const list = async (session: { cookie: string }) => {
    const response = await app.inject({ method: 'GET', url: '/api/v1/tasks', headers: authed(session.cookie) });
    expect(response.statusCode, response.body).toBe(200);
    return taskListResponseSchema.parse(response.json());
  };

  it('derives waitingFor for a queued task whose assignee’s provider is exhausted, for every member, and drops it after the reset', async () => {
    const owner = await signUp(app);
    await setOrganization(owner.organizationId, { requirePlanApproval: false });
    await createAgentViaApi(app, owner, 'CEO', { provider: 'openai', model: 'gpt-5.6-terra' });
    const project = await startProject(app, owner);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await list(viewer)).items[0]?.waitingFor).toBeNull();

    const resetsAt = new Date(Date.now() + 2 * 3_600_000);
    await testPrisma.providerUsageWindow.create({
      data: { provider: 'openai', window: 'five_hour', utilization: '1.0000', resetsAt, status: null, limited: false, source: 'event', observedAt: new Date(), cliVersion: null },
    });
    const board = await list(viewer);
    expect(board.items.find((t) => t.id === project.rootTaskId)?.waitingFor).toEqual({ provider: 'openai', window: 'five_hour', resetsAt: resetsAt.toISOString() });
    const detail = projectDetailSchema.parse((await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}`, headers: authed(viewer.cookie) })).json());
    expect(detail.tasks.find((t) => t.id === project.rootTaskId)?.waitingFor).toMatchObject({ provider: 'openai', window: 'five_hour' });

    // After the reset the note is gone, with no write to the task.
    await testPrisma.providerUsageWindow.updateMany({ where: { provider: 'openai' }, data: { resetsAt: new Date(Date.now() - 1000) } });
    expect((await list(viewer)).items.find((t) => t.id === project.rootTaskId)?.waitingFor).toBeNull();
  });

});
