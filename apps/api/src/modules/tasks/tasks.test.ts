import type { FastifyInstance } from 'fastify';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { FakeTransport } from '@aico/agent-runtime';
import { boardTaskSchema, errorResponseSchema, projectDetailSchema, retryTaskResponseSchema, runListResponseSchema, taskListResponseSchema } from '@aico/shared';
import {
  authed,
  createAgentViaApi,
  createMemberSession,
  createTestApp,
  setOrganization,
  signUp,
  startProject,
  testPrisma,
  type TestSession,
} from '../../../test/helpers.ts';
import { runProjectWork } from '../../../test/orchestration.ts';
import { gatedProject } from '../../../test/phase5.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

async function company() {
  const owner = await signUp(app);
  await setOrganization(owner.organizationId, { requirePlanApproval: false });
  const ceo = await createAgentViaApi(app, owner, 'CEO');
  const ba = await createAgentViaApi(app, owner, 'BUSINESS_ANALYST');
  await createAgentViaApi(app, owner, 'PRODUCT_MANAGER');
  await createAgentViaApi(app, owner, 'ENGINEERING_LEAD');
  return { owner, ceo, ba };
}

const list = async (session: TestSession, query = '') => {
  const response = await app.inject({ method: 'GET', url: `/api/v1/tasks${query}`, headers: authed(session.cookie) });
  expect(response.statusCode, response.body).toBe(200);
  return taskListResponseSchema.parse(response.json());
};

/** A BA that never produces valid output: CEO succeeds, BA fails (not retryable), project fails. */
const failingBa = () =>
  new FakeTransport({ respond: (req) => (req.outputSchemaId === 'ceo.delegation' ? { kind: 'fixture' } : { kind: 'invalid' }) });

describe('GET /tasks', () => {
  it('lists the organization’s tasks newest first with counts, filters and no outputs', async () => {
    const { owner, ba } = await company();
    const first = await startProject(app, owner, 'First');
    await runProjectWork(first.id);
    const second = await startProject(app, owner, 'Second');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');

    // First: CEO, EL, PM, BA succeeded; the QA test plan and 5 engineering tasks blocked (no UI/UX, frontend, backend,
    // SECURITY or QA agent: no_eligible_agent; Phase 5 runs every role).
    const all = await list(viewer, '?limit=100');
    expect(all.items.map((t) => t.projectName)).toEqual(['Second', ...Array.from({ length: 10 }, () => 'First')]);
    expect(all.counts).toMatchObject({ queued: 1, succeeded: 4, blocked: 6, pending: 0, awaiting_approval: 0 });
    expect(JSON.stringify(all)).not.toContain('functionalRequirements');
    expect(all.items[0]).toMatchObject({ id: second.rootTaskId, status: 'queued', assigneeRole: 'CEO' });

    const byProject = await list(viewer, `?projectId=${first.id}&status=succeeded`);
    expect(byProject.items.map((t) => t.status)).toEqual(['succeeded', 'succeeded', 'succeeded', 'succeeded']);
    expect(byProject.counts).toMatchObject({ queued: 0, succeeded: 4, blocked: 6 });

    // REQ-25, AC-18: the role filter narrows items and counts alike.
    const frontend = await list(viewer, `?projectId=${first.id}&assigneeRole=FRONTEND`);
    expect(frontend.items.map((t) => [t.assigneeRole, t.blockedReason, t.latestPullRequest, t.approvalKind])).toEqual([['FRONTEND', 'no_eligible_agent', null, null]]);
    expect(frontend.counts).toMatchObject({ blocked: 1, succeeded: 0, queued: 0 });
    const laterPhase = await list(viewer, '?assigneeRole=SECURITY&assigneeRole=QA');
    expect(laterPhase.items.map((t) => t.blockedReason)).toEqual(Array.from({ length: 3 }, () => 'no_eligible_agent'));
    expect(laterPhase.counts.blocked).toBe(3);
    expect((await app.inject({ method: 'GET', url: '/api/v1/tasks?assigneeRole=JANITOR', headers: authed(viewer.cookie) })).statusCode).toBe(400);

    const byAgent = await list(viewer, `?assigneeAgentId=${ba.id}`);
    expect(byAgent.items).toHaveLength(1);
    expect(byAgent.items[0]).toMatchObject({ assignee: { id: ba.id }, status: 'succeeded' });

    const page = await list(viewer, '?limit=2');
    expect(page.items).toHaveLength(2);
    const next = await list(viewer, `?limit=2&cursor=${page.nextCursor}`);
    expect(next.items.map((t) => t.id)).not.toContain(page.items[0]!.id);
    expect(next.items).toHaveLength(2);
  });

  it('rejects unknown statuses and returns an empty board for another organization’s filter ids', async () => {
    const { owner } = await company();
    const project = await startProject(app, owner);
    const stranger = await signUp(app);
    expect((await app.inject({ method: 'GET', url: '/api/v1/tasks?status=done', headers: authed(owner.cookie) })).statusCode).toBe(400);
    const leak = await list(stranger, `?projectId=${project.id}`);
    expect(leak.items).toEqual([]);
    expect(Object.values(leak.counts).every((n) => n === 0)).toBe(true);
  });
});

describe('POST /tasks/:id/retry', () => {
  it('re-queues a failed task on its job, reopens the project and audits once (AC-11)', async () => {
    const { owner } = await company();
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const project = await startProject(app, owner);
    await runProjectWork(project.id, failingBa());
    const baTask = await testPrisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole: 'BUSINESS_ANALYST' } });
    expect(baTask.status).toBe('failed');

    const response = await app.inject({ method: 'POST', url: `/api/v1/tasks/${baTask.id}/retry`, headers: authed(admin.cookie) });
    expect(response.statusCode, response.body).toBe(200);
    expect(boardTaskSchema.parse(response.json())).toMatchObject({ id: baTask.id, status: 'queued', maxAttempts: 4 });
    expect(await testPrisma.job.findUniqueOrThrow({ where: { idempotencyKey: `task:${baTask.id}` } })).toMatchObject({ status: 'queued', attempts: 0 });
    expect((await testPrisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('active');

    expect((await app.inject({ method: 'POST', url: `/api/v1/tasks/${baTask.id}/retry`, headers: authed(admin.cookie) })).statusCode).toBe(200);
    const audits = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: 'task.retried' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: admin.userId, targetType: 'task', targetId: baTask.id });
    expect(audits[0]!.metadata).toMatchObject({
      projectId: project.id,
      projectName: 'Todo app',
      taskTitle: 'Specify requirements',
      from: 'failed',
      to: 'queued',
    });
    // Titles and names are work content (A-22): viewers see them in the audit log.
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const log = await app.inject({ method: 'GET', url: '/api/v1/audit-logs?limit=100', headers: authed(viewer.cookie) });
    const entry = (log.json() as { items: { action: string; metadata: Record<string, unknown> }[] }).items.find((e) => e.action === 'task.retried');
    expect(entry?.metadata).toMatchObject({ projectName: 'Todo app', taskTitle: 'Specify requirements' });

    // The retried task runs (and fails again) with the real orchestrator.
    await runProjectWork(project.id, failingBa());
    expect((await testPrisma.task.findUniqueOrThrow({ where: { id: baTask.id } })).attempts).toBe(2);
  });

  it('refuses ineligible tasks with 409 and the reason, viewers with 403, strangers with 404', async () => {
    const { owner } = await company();
    const project = await startProject(app, owner);
    await runProjectWork(project.id, failingBa());
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const stranger = await signUp(app);
    const baTask = await testPrisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole: 'BUSINESS_ANALYST' } });
    const retry = (session: TestSession, id: string) =>
      app.inject({ method: 'POST', url: `/api/v1/tasks/${id}/retry`, headers: authed(session.cookie) });

    const root = await retry(owner, project.rootTaskId);
    expect(root.statusCode).toBe(409);
    expect(errorResponseSchema.parse(root.json()).error).toMatchObject({ code: 'TASK_NOT_RETRYABLE', details: { reason: 'status' } });
    expect((await retry(viewer, baTask.id)).statusCode).toBe(403);
    expect((await retry(stranger, baTask.id)).statusCode).toBe(404);

    await testPrisma.agent.update({ where: { id: baTask.assigneeAgentId! }, data: { enabled: false } });
    const unavailable = await retry(owner, baTask.id);
    expect(errorResponseSchema.parse(unavailable.json()).error).toMatchObject({ code: 'AGENT_UNAVAILABLE', details: { reason: 'agent_unavailable' } });
  });
});

describe('POST /tasks/:id/retry: the Phase 5 extension (REQ-17)', () => {
  it('retries an engineering task parked before Phase 5 and reopens its blocked dependents; refuses non-engineering tasks', async () => {
    const { owner, project, apiTaskId } = await gatedProject(app);
    const retry = (session: TestSession, id: string) => app.inject({ method: 'POST', url: `/api/v1/tasks/${id}/retry`, headers: authed(session.cookie) });
    const dependent = await testPrisma.task.create({
      data: {
        organizationId: owner.organizationId,
        projectId: project.id,
        parentTaskId: (await testPrisma.task.findUniqueOrThrow({ where: { id: apiTaskId } })).parentTaskId,
        title: 'Parked dependent',
        objective: 'Show the backend data.',
        acceptanceCriteria: ['Shows data'],
        assigneeRole: 'FRONTEND',
        outputSchemaId: 'engineer.code_change',
        status: 'blocked',
        blockedReason: 'dependency_not_runnable_until_phase_5',
        delegationKey: 'parked',
      },
    });
    await testPrisma.taskDependency.create({ data: { organizationId: owner.organizationId, taskId: dependent.id, dependsOnTaskId: apiTaskId } });
    await testPrisma.task.update({ where: { id: apiTaskId }, data: { status: 'blocked', blockedReason: 'role_not_runnable_until_phase_5' } });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const stranger = await signUp(app);
    expect((await retry(viewer, apiTaskId)).statusCode).toBe(403);
    expect((await retry(stranger, apiTaskId)).statusCode).toBe(404);
    const response = await retry(owner, apiTaskId);
    expect(response.statusCode, response.body).toBe(200);
    expect(retryTaskResponseSchema.parse(response.json())).toMatchObject({ id: apiTaskId, status: 'queued', reopenedTaskIds: [dependent.id] });
    expect(await testPrisma.task.findUniqueOrThrow({ where: { id: dependent.id } })).toMatchObject({ status: 'pending', blockedReason: null });

    const ba = await testPrisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole: 'BUSINESS_ANALYST' } });
    await testPrisma.task.update({ where: { id: ba.id }, data: { status: 'blocked', blockedReason: 'role_not_runnable_until_phase_5' } });
    const refused = await retry(owner, ba.id);
    expect(refused.statusCode).toBe(409);
    expect(errorResponseSchema.parse(refused.json()).error).toMatchObject({ code: 'TASK_NOT_RETRYABLE', details: { reason: 'not_engineering_task' } });
  });
});

describe('Phase 7: what a task waits for, and deferred runs (REQ-51, AC-40)', () => {
  // Host-scoped window rows: only `openai` is exhausted here (no other test file runs Codex agents), and removed after.
  afterEach(async () => {
    await testPrisma.providerUsageWindow.deleteMany({ where: { provider: 'openai' } });
  });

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

  it('serves a deferred run with its provider, deferral and a null (not reported) cost', async () => {
    const owner = await signUp(app);
    await setOrganization(owner.organizationId, { requirePlanApproval: false });
    const ceo = await createAgentViaApi(app, owner, 'CEO', { provider: 'openai', model: 'gpt-5.6-terra' });
    const project = await startProject(app, owner);
    const agent = await testPrisma.agent.findUniqueOrThrow({ where: { id: ceo.id } });
    const resetsAt = new Date(Date.now() + 3_600_000);
    const run = await testPrisma.agentRun.create({
      data: {
        organizationId: owner.organizationId,
        projectId: project.id,
        taskId: project.rootTaskId,
        agentId: ceo.id,
        agentConfigVersionId: agent.currentConfigVersionId!,
        attempt: 1,
        status: 'deferred',
        failureCategory: 'provider_rate_limited',
        retryable: true,
        idempotencyKey: `task:${project.rootTaskId}`,
        traceId: '0'.repeat(31) + '3',
        model: 'gpt-5.6-terra',
        transport: 'codex-cli',
        provider: 'openai',
        deferralWindow: 'five_hour',
        deferralResetsAt: resetsAt,
      },
    });
    const runs = runListResponseSchema.parse((await app.inject({ method: 'GET', url: '/api/v1/runs', headers: authed(owner.cookie) })).json());
    expect(runs.items.find((r) => r.id === run.id)).toMatchObject({
      status: 'deferred',
      provider: 'openai',
      transport: 'codex-cli',
      costUsd: null,
      costPartial: false,
      deferral: { provider: 'openai', window: 'five_hour', resetsAt: resetsAt.toISOString() },
    });
    const detail = projectDetailSchema.parse((await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}`, headers: authed(owner.cookie) })).json());
    expect(detail.runs.find((r) => r.id === run.id)).toMatchObject({ status: 'deferred', deferral: { window: 'five_hour' }, costUsd: null });
    expect(detail.totals).toMatchObject({ costUsd: null, costPartial: false });
    const summary = (await app.inject({ method: 'GET', url: '/api/v1/projects', headers: authed(owner.cookie) })).json() as { items: { id: string; totalCostUsd: string | null; totalTokens: number }[] };
    expect(summary.items.find((p) => p.id === project.id)).toMatchObject({ totalCostUsd: null, totalTokens: 0 });
  });
});
