import { afterEach, afterAll, describe, expect, it } from 'vitest';
import { FakeTransport, type FakeReply, type ModelTransport, type TransportSet, type WindowObservation } from '@aico/agent-runtime';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { createLogger } from '@aico/observability';
import { DEFAULT_QUALITY_POLICY, taskIdempotencyKey, USAGE_DEFERRAL } from '@aico/shared';
import { createAgent, createCompany, createProject, planningOnly, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import { Orchestrator } from './orchestrator.ts';
import { claimJobs } from './queue.ts';
import { exhaustedProviders, recordWindowObservations } from './usage-windows.ts';

/**
 * Phase 7 (ADR 0018): providers per call, deferral on exhausted windows (claim, start, signal), the loop guard, the Codex
 * refusal, and the host window rows. The window table is host-scoped and shared by every test file running in parallel,
 * so these tests exhaust only `openai` (no other test file has Codex agents) and remove its rows after each test.
 */
const prisma = createPrismaClient(TEST_DATABASE_URL);
const logger = createLogger({ name: 'test', level: 'silent' });
afterEach(async () => {
  await prisma.providerUsageWindow.deleteMany({ where: { provider: 'openai' } });
});
afterAll(() => prisma.$disconnect());

function orchestrator(transport: ModelTransport | TransportSet = new FakeTransport(), queue = uniqueQueue('p7')) {
  return new Orchestrator({ prisma, transport, artifactStore: testArtifactStore(), logger, queue, workerId: 'w1' });
}
const replies =
  (...list: FakeReply[]) =>
  (_req: unknown, i: number) =>
    list[i] ?? list.at(-1)!;

const inHours = (h: number) => new Date(Date.now() + h * 3_600_000);
const observation = (o: Partial<WindowObservation> = {}): WindowObservation => ({
  provider: 'openai',
  window: 'five_hour',
  utilization: 1,
  resetsAt: inHours(2),
  status: null,
  limited: false,
  limitType: null,
  source: 'event',
  observedAt: new Date(),
  cliVersion: '0.154.0',
  ...o,
});

async function codexCompany(queue: string) {
  const company = await createCompany(prisma, { ceo: { provider: 'openai' }, ba: null, pm: null, el: null });
  const created = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue });
  return { ...company, ...created };
}

describe('host window rows (REQ-31, REQ-35, AC-26)', () => {
  it('keeps the newest observation when calls finish out of order', async () => {
    const newer = new Date();
    const older = new Date(newer.getTime() - 60_000);
    await recordWindowObservations(prisma, [observation({ utilization: 0.4, observedAt: newer })]);
    await recordWindowObservations(prisma, [observation({ utilization: 0.2, observedAt: older })]);
    const row = await prisma.providerUsageWindow.findUniqueOrThrow({ where: { provider_window: { provider: 'openai', window: 'five_hour' } } });
    expect(Number(row.utilization)).toBe(0.4);
    await recordWindowObservations(prisma, [observation({ utilization: 0.55, observedAt: new Date(newer.getTime() + 1000), limitType: 'x'.repeat(60) })]);
    const updated = await prisma.providerUsageWindow.findUniqueOrThrow({ where: { provider_window: { provider: 'openai', window: 'five_hour' } } });
    expect(Number(updated.utilization)).toBe(0.55);
    expect(updated.limitType).toHaveLength(40);
  });

  it('applies R1: exhausted at 100% or when limited, until the reset (REQ-41)', async () => {
    await recordWindowObservations(prisma, [observation({ utilization: 0.95 })]);
    expect((await exhaustedProviders(prisma)).has('openai')).toBe(false);
    await recordWindowObservations(prisma, [observation({ utilization: 0.95, limited: true, observedAt: new Date(Date.now() + 1) })]);
    expect((await exhaustedProviders(prisma)).get('openai')).toMatchObject({ window: 'five_hour' });
    await recordWindowObservations(prisma, [observation({ utilization: 1.02, resetsAt: new Date(Date.now() - 1000), observedAt: new Date(Date.now() + 2) })]);
    expect((await exhaustedProviders(prisma)).has('openai')).toBe(false);
  });
});

describe('providers per call (REQ-16, AC-13)', () => {
  it('records each run’s provider and transport, and a Codex call’s null cost', async () => {
    const claude = new FakeTransport();
    const codex = new FakeTransport();
    const transports: TransportSet = { forProvider: (p) => (p === 'openai' ? codex : claude) };
    const orch = orchestrator(transports);
    const company = await createCompany(prisma, { ba: { provider: 'openai' }, pm: null, el: null });
    const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
    await orch.drain();
    const runs = await prisma.agentRun.findMany({ where: { projectId: project.id }, include: { costRecords: true, task: true }, orderBy: { createdAt: 'asc' } });
    const ceoRun = runs.find((r) => r.task.assigneeRole === 'CEO');
    const baRun = runs.find((r) => r.task.assigneeRole === 'BUSINESS_ANALYST');
    expect(ceoRun).toMatchObject({ provider: 'anthropic', status: 'succeeded' });
    expect(baRun).toMatchObject({ provider: 'openai', status: 'succeeded' });
    expect(ceoRun?.costRecords[0]).toMatchObject({ provider: 'anthropic' });
    expect(ceoRun?.costRecords[0]?.costUsd).not.toBeNull();
    expect(baRun?.costRecords[0]).toMatchObject({ provider: 'openai', costUsd: null });
    expect(claude.requests.every((r) => r.provider === 'anthropic')).toBe(true);
    expect(codex.requests.map((r) => r.provider)).toEqual(['openai']);
  });
});

describe('the Codex gate (A-1, AC-17)', () => {
  it('fails a coding task of a Codex agent at start: policy_violation, not retryable, no model call', async () => {
    const transport = new FakeTransport();
    const orch = orchestrator(transport);
    const company = await createCompany(prisma, { ba: null, pm: null, el: null });
    const ctx = { organizationId: company.organizationId, userId: company.userId, departmentId: company.departmentId };
    const be = await createAgent(prisma, ctx, { role: 'BACKEND', provider: 'openai' });
    const project = await prisma.project.create({ data: { organizationId: company.organizationId, name: 'P', brief: 'B', createdById: company.userId } });
    const task = await prisma.task.create({
      data: { organizationId: company.organizationId, projectId: project.id, title: 'API', objective: 'o', assigneeRole: 'BACKEND', assigneeAgentId: be.id, status: 'queued', outputSchemaId: 'engineer.code_change' },
    });
    await prisma.job.create({ data: { organizationId: company.organizationId, queue: orch.queue, kind: 'run_task', payload: { taskId: task.id }, idempotencyKey: taskIdempotencyKey(task.id), projectId: project.id } });
    await orch.drain();
    expect(transport.requests).toHaveLength(0);
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({
      status: 'failed',
      failureCategory: 'policy_violation',
      failureDetail: 'provider_unsupported_for_purpose',
      retryable: false,
      provider: 'openai',
    });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('failed');
  });
});

describe('deferral on exhausted windows (REQ-42–REQ-50)', () => {
  it('claims another provider’s job while 210 earlier jobs of an exhausted provider wait (AC-32, REQ-48)', async () => {
    const queue = uniqueQueue('p7claim');
    const codex = await createCompany(prisma, { ceo: { provider: 'openai' }, ba: null, pm: null, el: null });
    const past = new Date(Date.now() - 3_600_000);
    const projects = await prisma.project.createManyAndReturn({
      data: Array.from({ length: 210 }, (_, i) => ({ organizationId: codex.organizationId, name: `P${i}`, brief: 'b', createdById: codex.userId })),
      select: { id: true },
    });
    const tasks = await prisma.task.createManyAndReturn({
      data: projects.map((p) => ({ organizationId: codex.organizationId, projectId: p.id, title: 't', objective: 'o', assigneeRole: 'CEO' as const, assigneeAgentId: codex.ceo.id, status: 'queued' as const, outputSchemaId: 'ceo.delegation' })),
      select: { id: true, projectId: true },
    });
    await prisma.job.createMany({
      data: tasks.map((t) => ({ organizationId: codex.organizationId, queue, kind: 'run_task' as const, payload: { taskId: t.id }, idempotencyKey: taskIdempotencyKey(t.id), projectId: t.projectId, runAfter: past })),
    });
    await prisma.organization.update({ where: { id: codex.organizationId }, data: { maxConcurrentRuns: 8, maxConcurrentRunsPerProject: 8 } });
    const claude = await createCompany(prisma, { ba: null, pm: null, el: null });
    const { job: claudeJob } = await createProject(prisma, { organizationId: claude.organizationId, userId: claude.userId, ceoId: claude.ceo.id, queue });
    await recordWindowObservations(prisma, [observation()]);

    const claimed = await claimJobs(prisma, { queue, workerId: 'w', limit: 2, leaseMs: 60_000 });
    expect(claimed.map((j) => j.id)).toEqual([claudeJob.id]);
    const waiting = await prisma.job.findMany({ where: { queue, organizationId: codex.organizationId } });
    expect(waiting.every((j) => j.status === 'queued' && j.attempts === 0)).toBe(true);

    // After the reset (derived: no write needed) the Codex jobs are claimed again.
    await prisma.providerUsageWindow.updateMany({ where: { provider: 'openai' }, data: { resetsAt: new Date(Date.now() - 1000) } });
    expect(await claimJobs(prisma, { queue, workerId: 'w', limit: 2, leaseMs: 60_000 })).toHaveLength(2);
  });

  it('defers a job leased before its provider ran out at start: no run row, attempt refunded, due at reset + 5–65 s (AC-33)', async () => {
    const orch = orchestrator();
    const { job, task } = await codexCompany(orch.queue);
    const [claimed] = await orch.claim(1);
    expect(claimed?.id).toBe(job.id);
    const reset = inHours(2);
    await recordWindowObservations(prisma, [observation({ resetsAt: reset })]);
    expect((await orch.startRun(claimed!)).kind).toBe('deferred');
    expect(await prisma.agentRun.count({ where: { taskId: task.id } })).toBe(0);
    const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(row).toMatchObject({ status: 'queued', attempts: 0 });
    expect(row.runAfter.getTime()).toBeGreaterThanOrEqual(reset.getTime() + USAGE_DEFERRAL.jitterMinMs);
    expect(row.runAfter.getTime()).toBeLessThanOrEqual(reset.getTime() + USAGE_DEFERRAL.jitterMaxMs);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('queued');
  });

  it('ends a Claude run deferred on the rate-limit signal: task queued, attempts refunded, earlier calls recorded (AC-35)', async () => {
    const reset = inHours(2);
    const transport = new FakeTransport({ respond: replies({ kind: 'invalid' }, { kind: 'rate_limited', window: 'five_hour', resetsAt: reset }) });
    const orch = orchestrator(transport);
    const company = await createCompany(prisma, { ba: null, pm: null, el: null });
    const { job, task } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
    const [claimed] = await orch.claim(1);
    expect(await orch.process(claimed!)).toBe('deferred');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(run).toMatchObject({ status: 'deferred', failureCategory: 'provider_rate_limited', retryable: true, deferralWindow: 'five_hour', deferralResetsAt: reset, provider: 'anthropic' });
    expect(await prisma.costRecord.count({ where: { runId: run.id } })).toBe(1);
    expect(await prisma.agentEvent.count({ where: { runId: run.id, type: 'run.deferred' } })).toBe(1);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'queued', attempts: 0 });
    const row = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    // The completed first call reset the loop guard; this deferral counts once.
    expect(row).toMatchObject({ status: 'queued', attempts: 0, deferrals: 1 });
    expect(row.runAfter.getTime()).toBeGreaterThanOrEqual(reset.getTime() + USAGE_DEFERRAL.jitterMinMs);
    // The next attempt reuses the attempt number the deferred run had (it spent nothing).
    await prisma.job.update({ where: { id: job.id }, data: { runAfter: new Date(Date.now() - 1000) } });
    transport.requests.length = 0;
    const done = new FakeTransport();
    const next = orchestrator(done, orch.queue);
    await next.drain();
    const runs = await prisma.agentRun.findMany({ where: { taskId: task.id }, orderBy: { createdAt: 'asc' } });
    expect(runs.map((r) => [r.attempt, r.status])).toEqual([
      [1, 'deferred'],
      [1, 'succeeded'],
    ]);
  });

  it('defers a Codex run on its rate-limit signal and marks the window limited through the sink (AC-35)', async () => {
    const reset = inHours(3);
    const transport = new FakeTransport({
      respond: replies({ kind: 'rate_limited', window: 'five_hour', resetsAt: reset }),
      onWindows: (o) => void recordWindowObservations(prisma, o),
    });
    const orch = orchestrator(transport);
    const { task } = await codexCompany(orch.queue);
    const [claimed] = await orch.claim(1);
    expect(await orch.process(claimed!)).toBe('deferred');
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ status: 'deferred', provider: 'openai', deferralResetsAt: reset });
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(await prisma.providerUsageWindow.findUniqueOrThrow({ where: { provider_window: { provider: 'openai', window: 'five_hour' } } })).toMatchObject({ limited: true, resetsAt: reset });
    expect((await exhaustedProviders(prisma)).get('openai')?.resetsAt).toEqual(reset);
  });

  it('waits 15 minutes when the signal names no reset (REQ-49, AC-38)', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'rate_limited', window: null, resetsAt: null }) });
    const orch = orchestrator(transport);
    const company = await createCompany(prisma, { ba: null, pm: null, el: null });
    const { job } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
    const before = Date.now();
    const [claimed] = await orch.claim(1);
    expect(await orch.process(claimed!)).toBe('deferred');
    const runAfter = (await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).runAfter.getTime();
    expect(runAfter).toBeGreaterThanOrEqual(before + USAGE_DEFERRAL.noResetDelayMs + USAGE_DEFERRAL.jitterMinMs);
    expect(runAfter).toBeLessThanOrEqual(Date.now() + USAGE_DEFERRAL.noResetDelayMs + USAGE_DEFERRAL.jitterMaxMs);
  });

  it('fails the 11th consecutive signal deferral as a retryable model_error (REQ-50, AC-39)', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'rate_limited' }) });
    const orch = orchestrator(transport);
    const company = await createCompany(prisma, { ba: null, pm: null, el: null });
    const { job, task } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
    await prisma.job.update({ where: { id: job.id }, data: { deferrals: USAGE_DEFERRAL.maxConsecutiveDeferrals } });
    const [claimed] = await orch.claim(1);
    expect(await orch.process(claimed!)).toBe('retry');
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ status: 'failed', failureCategory: 'model_error', retryable: true });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(0);
  });

  it('never resets the count for a refused call that reported usage: two runs from 9 fail at the cap (CR-9, REQ-50)', async () => {
    const usage = { inputTokens: 900, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 };
    const transport = new FakeTransport({ respond: replies({ kind: 'rate_limited', usage }) });
    const orch = orchestrator(transport);
    const company = await createCompany(prisma, { ba: null, pm: null, el: null });
    const { job, task } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
    await prisma.job.update({ where: { id: job.id }, data: { deferrals: USAGE_DEFERRAL.maxConsecutiveDeferrals - 1 } });
    const [first] = await orch.claim(1);
    expect(await orch.process(first!)).toBe('deferred');
    // The refused call's usage is still recorded as cost, but it did not reset the count.
    const deferredRun = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(await prisma.costRecord.count({ where: { runId: deferredRun.id } })).toBe(1);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(USAGE_DEFERRAL.maxConsecutiveDeferrals);
    await prisma.job.update({ where: { id: job.id }, data: { runAfter: new Date(Date.now() - 1000) } });
    const [second] = await orch.claim(1);
    expect(await orch.process(second!)).toBe('retry');
    const runs = await prisma.agentRun.findMany({ where: { taskId: task.id }, orderBy: { createdAt: 'asc' } });
    expect(runs.at(-1)).toMatchObject({ status: 'failed', failureCategory: 'model_error', retryable: true });
  });

  it('counts consecutive deferrals and resets them after a completed call (REQ-50)', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'rate_limited' }) });
    const orch = orchestrator(transport);
    const company = await createCompany(prisma, { ba: null, pm: null, el: null });
    const { job } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
    const [claimed] = await orch.claim(1);
    await orch.process(claimed!);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(1);
    await prisma.job.update({ where: { id: job.id }, data: { runAfter: new Date(Date.now() - 1000) } });
    const after = orchestrator(new FakeTransport(), orch.queue);
    await after.drain();
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(0);
  });

  it('waits for the reviewers’ earliest reset when every eligible reviewer of a required review is exhausted (REQ-44)', async () => {
    // End to end this cannot be reached today: coding agents and reviewers can only be on Claude (Codex does neither,
    // A-1), so an exhaustion that rules out every reviewer also defers the assignee first (REQ-43, AC-33 above). The rule
    // itself is exercised directly with an exhaustion map.
    const orch = orchestrator();
    const company = await createCompany(prisma, { ba: null, pm: null, el: null });
    const ctx = { organizationId: company.organizationId, userId: company.userId, departmentId: company.departmentId };
    const backend = await createAgent(prisma, ctx, { role: 'BACKEND' });
    const security = await createAgent(prisma, ctx, { role: 'SECURITY' });
    await createAgent(prisma, ctx, { role: 'QA' });
    type Pick = (tx: unknown, input: Record<string, unknown>) => Promise<{ kind: string; until?: Date; reviewers?: Record<string, { agentId: string }> }>;
    const pick = (orch as unknown as { pickReviewers: Pick }).pickReviewers.bind(orch);
    const policy = { ...DEFAULT_QUALITY_POLICY, securityReview: true, qaReview: true };
    const soon = inHours(1);
    const exhausted = new Map([['anthropic', { window: 'five_hour' as const, resetsAt: soon }]]);
    expect(await prisma.$transaction((tx) => pick(tx, { organizationId: company.organizationId, assigneeAgentId: backend.id, policy, exhausted }))).toEqual({ kind: 'exhausted', until: soon });
    // With the window fine, both reviewers are picked.
    const picked = await prisma.$transaction((tx) => pick(tx, { organizationId: company.organizationId, assigneeAgentId: backend.id, policy, exhausted: new Map() }));
    expect(picked).toMatchObject({ kind: 'picked', reviewers: { security: { agentId: security.id } } });
  });

  it('keeps pause and cancel working on a waiting task (REQ-52, AC-41)', async () => {
    const orch = orchestrator();
    const { project, task, job } = await codexCompany(orch.queue);
    await recordWindowObservations(prisma, [observation()]);
    expect(await orch.claim(1)).toHaveLength(0);
    const { cancelProject } = await import('./control.ts');
    await prisma.$transaction((tx) => cancelProject(tx, { organizationId: project.organizationId, projectId: project.id, userId: project.createdById }));
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('cancelled');
    await prisma.providerUsageWindow.deleteMany({ where: { provider: 'openai' } });
    await orch.drain();
    expect(await prisma.agentRun.count({ where: { taskId: task.id } })).toBe(0);
    expect(['done', 'queued']).toContain((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status);
  });

  it('never excludes a planning-only Codex chain while its window is fine', async () => {
    const orch = orchestrator(new FakeTransport({ respond: planningOnly() }));
    const { task } = await codexCompany(orch.queue);
    await recordWindowObservations(prisma, [observation({ utilization: 0.5 })]);
    await orch.drain();
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('succeeded');
  });
});
