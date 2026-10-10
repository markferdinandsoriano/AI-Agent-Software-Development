import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeTransport, type FakeReply } from '@aico/agent-runtime';
import { createNotificationListener, createPrismaClient, type NotificationListener, type Prisma } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { createLogger } from '@aico/observability';
import { createAgent, createCompany, createProject, planningOnly, seedSpend, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import {
  cancelProject,
  ControlError,
  decideApproval,
  pauseProject,
  resumeProject,
  resolveDefect,
  retryTask,
} from './control.ts';
import { Orchestrator } from './orchestrator.ts';
import { createDelegatedTasks } from './workflow.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
const logger = createLogger({ name: 'test', level: 'silent' });
let listener: NotificationListener;
const notifications: Record<string, unknown>[] = [];
/** The listener must keep its connection: notifications written while it reconnects are lost. */
let disconnects = 0;
beforeAll(async () => {
  listener = createNotificationListener(TEST_DATABASE_URL, { minBackoffMs: 50, maxBackoffMs: 200 });
  listener.on('notification', (raw) => notifications.push(JSON.parse(raw) as Record<string, unknown>));
  listener.on('disconnect', () => disconnects++);
  // start() resolves even when the first connect fails (it retries in the background): wait for a confirmed LISTEN
  // before any write, so no notification of this file can be missed.
  const listening = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('LISTEN was not established within 15 s')), 15_000);
    listener.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await listener.start();
  await listening;
});

/**
 * A gate on the first notification matching `match` (already received or still to come). Notifications arrive
 * asynchronously after commit, so the test awaits the event itself rather than polling for a fixed time; the timeout
 * only turns a lost notification into a failure instead of a hang.
 */
function notification(match: (n: Record<string, unknown>) => boolean, timeoutMs = 15_000): Promise<Record<string, unknown>> {
  const seen = notifications.find(match);
  if (seen) return Promise.resolve(seen);
  return new Promise((resolve, reject) => {
    const onNotification = (raw: string) => {
      const parsed = JSON.parse(raw) as Record<string, unknown>;
      if (!match(parsed)) return;
      clearTimeout(timer);
      listener.off('notification', onNotification);
      resolve(parsed);
    };
    const timer = setTimeout(() => {
      listener.off('notification', onNotification);
      reject(new Error(`No matching notification within ${timeoutMs} ms (listener disconnects: ${disconnects})`));
    }, timeoutMs);
    listener.on('notification', onNotification);
  });
}
afterAll(async () => {
  await listener.close();
  await prisma.$disconnect();
});

function orchestrator(transport = new FakeTransport(), overrides: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}) {
  return new Orchestrator({ prisma, transport, artifactStore: testArtifactStore(), logger, queue: uniqueQueue(), workerId: 'w1', ...overrides });
}

const replies =
  (...list: FakeReply[]) =>
  (_req: unknown, i: number) =>
    list[i] ?? list.at(-1)!;

async function setup(options: Parameters<typeof createCompany>[1] = {}, orch = orchestrator(new FakeTransport({ respond: planningOnly() }))) {
  const company = await createCompany(prisma, options);
  const created = await createProject(prisma, {
    organizationId: company.organizationId,
    userId: company.userId,
    ceoId: company.ceo.id,
    queue: orch.queue,
  });
  return { ...company, ...created, orch };
}

const tx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn);

async function controlError(promise: Promise<unknown>): Promise<ControlError> {
  const error = await promise.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof ControlError)) throw new Error(`Expected a ControlError, got ${String(error)}`);
  return error;
}

async function waitFor<T>(read: () => Promise<T> | T, done: (value: T) => boolean, timeoutMs = 5_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const project = (id: string) => prisma.project.findUniqueOrThrow({ where: { id } });
const makeDue = (queue: string) =>
  prisma.job.updateMany({ where: { queue, status: 'queued' }, data: { runAfter: new Date(Date.now() - 1000) } });
const task = (id: string) => prisma.task.findUniqueOrThrow({ where: { id } });

describe('pause and resume', () => {
  it('defers a claimed job of a paused project without spending an attempt or starting a run (AC-1)', async () => {
    const { orch, project: p, task: t, job, userId, organizationId } = await setup();
    expect(await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }))).toMatchObject({ changed: true });
    expect(await project(p.id)).toMatchObject({ status: 'paused', pausedById: userId, pausedReason: 'owner', pausedAt: expect.any(Date) });
    // Pausing pushes the project's waiting jobs out (perf F6), so the poller does not churn on them.
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).runAfter.getTime() - Date.now()).toBeGreaterThan(50 * 60_000);
    expect(await orch.claim(1)).toEqual([]);

    // A job that still comes due (e.g. enqueued before the pause committed) is deferred at claim.
    await makeDue(orch.queue);
    const [claimed] = await orch.claim(1);
    expect(await orch.process(claimed!)).toBe('deferred');
    const after = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(after).toMatchObject({ status: 'queued', attempts: 0, leaseToken: null });
    expect(after.runAfter.getTime() - Date.now()).toBeGreaterThan(25_000);
    expect(await task(t.id)).toMatchObject({ status: 'queued', attempts: 0 });
    expect(await prisma.agentRun.count({ where: { taskId: t.id } })).toBe(0);
    expect(await orch.claim(1)).toEqual([]);
  });

  it('reports the status it found under the project lock (CR-7)', async () => {
    const { project: p, userId, organizationId } = await setup();
    expect(await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }))).toEqual({ changed: true, from: 'active', status: 'paused' });
    expect(await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }))).toEqual({ changed: false, from: 'paused', status: 'paused' });
    expect(await tx((db) => resumeProject(db, { organizationId, projectId: p.id }))).toEqual({ changed: true, from: 'paused', status: 'active' });
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    expect(await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }))).toEqual({ changed: true, from: 'paused', status: 'cancelled' });
  });

  it('is idempotent and refuses invalid transitions', async () => {
    const { project: p, userId, organizationId } = await setup();
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    expect(await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }))).toMatchObject({ changed: false });
    await prisma.project.update({ where: { id: p.id }, data: { status: 'completed' } });
    const error = await controlError(tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId })));
    expect(error).toMatchObject({ code: 'CONFLICT', details: { reason: 'invalid_transition', status: 'completed' } });
    expect((await controlError(tx((db) => resumeProject(db, { organizationId, projectId: p.id })))).code).toBe('CONFLICT');
  });

  it('resumes: the deferred job becomes due at once (AC-2)', async () => {
    const { orch, project: p, job, userId, organizationId } = await setup();
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    await makeDue(orch.queue);
    const [claimed] = await orch.claim(1);
    await orch.process(claimed!);
    expect(await tx((db) => resumeProject(db, { organizationId, projectId: p.id }))).toMatchObject({ changed: true });
    expect(await project(p.id)).toMatchObject({ status: 'active', pausedAt: null, pausedById: null, pausedReason: null });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).runAfter.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(await tx((db) => resumeProject(db, { organizationId, projectId: p.id }))).toMatchObject({ changed: false });
    await orch.drain();
    expect((await project(p.id)).status).toBe('completed');
  });

  it('refuses to resume while the organization is over its daily limit (A-14)', async () => {
    const { project: p, userId, organizationId, ceo } = await setup({ org: { dailyCostLimitUsd: '1.00' } });
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    await seedSpend(prisma, { organizationId, userId, agentId: ceo.id, costUsd: '1.000000' });
    expect((await controlError(tx((db) => resumeProject(db, { organizationId, projectId: p.id })))).code).toBe('ORG_BUDGET_EXCEEDED');
  });

  it('finalizes a paused project once every task is terminal (A-11)', async () => {
    const { orch, project: p, userId, organizationId } = await setup({ ba: null });
    const [claimed] = await orch.claim(1);
    const started = await orch.startRun(claimed!);
    if (started.kind !== 'started') throw new Error('expected a started run');
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    // The in-flight run finishes and is kept; the BA task is blocked (no BA), so everything is terminal.
    await orch.completeRun(claimed!, started, await orch.execute(started));
    expect((await project(p.id)).status).toBe('failed');
  });

  it('enqueues dependency-free work of a paused project, but its jobs wait for resume', async () => {
    const { orch, project: p, userId, organizationId } = await setup();
    const [claimed] = await orch.claim(1);
    const started = await orch.startRun(claimed!);
    if (started.kind !== 'started') throw new Error('expected a started run');
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    expect(await orch.completeRun(claimed!, started, await orch.execute(started))).toBe('succeeded');
    const ba = await prisma.task.findFirstOrThrow({ where: { projectId: p.id, assigneeRole: 'BUSINESS_ANALYST' } });
    expect(ba.status).toBe('queued');
    await orch.drain();
    expect(await task(ba.id)).toMatchObject({ status: 'queued', attempts: 0 });
    expect((await project(p.id)).status).toBe('paused');
  });
});

describe('cancel', () => {
  it('cancels a project with nothing running at once, and the claim then skips its job', async () => {
    const { orch, project: p, task: t, job, userId, organizationId } = await setup();
    expect(await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }))).toMatchObject({ changed: true, status: 'cancelled' });
    expect(await project(p.id)).toMatchObject({ status: 'cancelled', cancelledById: userId, cancelledAt: expect.any(Date) });
    expect((await task(t.id)).status).toBe('cancelled');
    await orch.drain();
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('done');
    expect(await prisma.agentRun.count({ where: { taskId: t.id } })).toBe(0);
    expect(await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }))).toMatchObject({ changed: false });
    expect((await controlError(tx((db) => resumeProject(db, { organizationId, projectId: p.id })))).details).toMatchObject({
      reason: 'invalid_transition',
      status: 'cancelled',
    });
  });

  it('cancels a claimed job of a cancelling project at claim (REQ-5)', async () => {
    const { orch, project: p, task: t, job } = await setup();
    await prisma.project.update({ where: { id: p.id }, data: { status: 'cancelling' } });
    const [claimed] = await orch.claim(1);
    expect(await orch.process(claimed!)).toBe('cancelled');
    expect((await task(t.id)).status).toBe('cancelled');
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('done');
    expect((await project(p.id)).status).toBe('cancelled');
  });

  it('aborts the in-flight run at the next heartbeat and ends everything cancelled (AC-3)', async () => {
    const transport = new FakeTransport({ delayMs: 10_000 });
    const { orch, project: p, task: t, job, userId, organizationId } = await setup({}, orchestrator(transport, { heartbeatMs: 50 }));
    const [claimed] = await orch.claim(1);
    const processing = orch.process(claimed!);
    await waitFor(() => task(t.id), (value) => value.status === 'running');
    const requested = Date.now();
    expect(await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }))).toMatchObject({ status: 'cancelling' });
    expect(await processing).toBe('cancelled');
    expect(Date.now() - requested).toBeLessThan(1_500);

    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: t.id } });
    expect(run).toMatchObject({ status: 'cancelled', failureCategory: 'cancelled_by_owner', retryable: false, costUnknown: true });
    expect((await task(t.id)).status).toBe('cancelled');
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('done');
    expect((await project(p.id)).status).toBe('cancelled');
    await orch.drain();
    expect(await prisma.agentRun.count({ where: { projectId: p.id } })).toBe(1);
  });

  it('records the completed call’s cost and marks the stopped call’s cost unknown (AC-4)', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'invalid' }, { kind: 'timeout' }) });
    const { orch, project: p, task: t, userId, organizationId } = await setup({}, orchestrator(transport, { heartbeatMs: 50 }));
    const [claimed] = await orch.claim(1);
    const processing = orch.process(claimed!);
    await waitFor(() => transport.requests.length, (n) => n === 2);
    await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }));
    expect(await processing).toBe('cancelled');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: t.id } });
    expect(await prisma.costRecord.count({ where: { runId: run.id } })).toBe(1);
    const results = await prisma.agentEvent.findMany({ where: { runId: run.id, type: 'model.result' }, orderBy: { id: 'asc' } });
    expect(results).toHaveLength(2);
    expect(results[1]!.payload).toMatchObject({ costUnknown: true, error: { category: 'aborted' } });
    expect(run.costUnknown).toBe(true);
  });

  it('does not accept a valid result that arrives after cancel was requested (A-9)', async () => {
    const { orch, project: p, task: t, userId, organizationId } = await setup();
    const [claimed] = await orch.claim(1);
    const started = await orch.startRun(claimed!);
    if (started.kind !== 'started') throw new Error('expected a started run');
    await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }));
    expect((await project(p.id)).status).toBe('cancelling');
    expect(await orch.completeRun(claimed!, started, await orch.execute(started))).toBe('cancelled');
    expect(await task(t.id)).toMatchObject({ status: 'cancelled', output: null });
    expect(await prisma.task.count({ where: { parentTaskId: t.id } })).toBe(0);
    expect(await prisma.costRecord.count({ where: { taskId: t.id } })).toBe(1);
    expect((await project(p.id)).status).toBe('cancelled');
  });

  it('keeps the 2A shutdown behaviour while the project is active (AC-5)', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'timeout' }) });
    const { orch, task: t, job } = await setup({}, orchestrator(transport));
    const [claimed] = await orch.claim(1);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    expect(await orch.process(claimed!, controller.signal)).toBe('requeued');
    expect(await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'queued', attempts: 0 });
    expect((await task(t.id)).status).toBe('queued');
  });

  it('treats a shutdown abort of a cancelling project as an owner cancel, never requeueing (edge 5)', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'timeout' }) });
    const { orch, project: p, task: t, userId, organizationId } = await setup({}, orchestrator(transport));
    const [claimed] = await orch.claim(1);
    const controller = new AbortController();
    const processing = orch.process(claimed!, controller.signal);
    await waitFor(() => task(t.id), (value) => value.status === 'running');
    await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }));
    controller.abort();
    expect(await processing).toBe('cancelled');
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: t.id } })).failureCategory).toBe('cancelled_by_owner');
  });

  it('lets the reaper finish a cancel when the worker died mid-run (edge 4)', async () => {
    const { orch, project: p, task: t, job, userId, organizationId } = await setup();
    const [claimed] = await orch.claim(1);
    await orch.startRun(claimed!);
    await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }));
    await prisma.job.update({ where: { id: job.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    expect(await orch.reapExpiredLeases()).toBe(1);
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: t.id } })).toMatchObject({
      status: 'cancelled',
      failureCategory: 'cancelled_by_owner',
    });
    expect((await task(t.id)).status).toBe('cancelled');
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('done');
    expect((await project(p.id)).status).toBe('cancelled');
  });

  it('refuses to cancel a finished project', async () => {
    const { project: p, userId, organizationId } = await setup();
    await prisma.project.update({ where: { id: p.id }, data: { status: 'failed' } });
    expect((await controlError(tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId })))).code).toBe('CONFLICT');
  });
});

describe('plan approval', () => {
  async function planned() {
    const ctx = await setup({ org: { requirePlanApproval: true } });
    await ctx.orch.drain();
    const tasks = await prisma.task.findMany({ where: { projectId: ctx.project.id }, orderBy: { id: 'asc' } });
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: ctx.project.id } });
    return { ...ctx, tasks, approval, ba: tasks.find((x) => x.assigneeRole === 'BUSINESS_ANALYST')! };
  }

  it('holds the CEO’s runnable delegations for approval with the merged order (AC-6, REQ-8, AC-2)', async () => {
    const { project: p, tasks, approval, ba, orch } = await planned();
    expect(tasks.map((x) => [x.assigneeRole, x.status, x.blockedReason])).toEqual([
      ['CEO', 'succeeded', null],
      ['ENGINEERING_LEAD', 'awaiting_approval', null],
      ['PRODUCT_MANAGER', 'awaiting_approval', null],
      ['BUSINESS_ANALYST', 'awaiting_approval', null],
    ]);
    expect(approval).toMatchObject({ kind: 'project_plan', subjectType: 'project', status: 'pending', organizationId: p.organizationId });
    expect(approval.payload).toMatchObject({
      summary: expect.any(String),
      tasks: [
        { key: 'technical-plan', role: 'ENGINEERING_LEAD', runnable: true, dependsOn: ['requirements', 'backlog'] },
        { key: 'backlog', role: 'PRODUCT_MANAGER', runnable: true, dependsOn: ['requirements'] },
        { taskId: ba.id, key: 'requirements', role: 'BUSINESS_ANALYST', runnable: true, dependsOn: [] },
      ],
    });
    expect(await prisma.job.count({ where: { queue: orch.queue } })).toBe(1);
    expect((await project(p.id)).status).toBe('active');
  });

  it('runs the delegated work once approved, and the project completes (AC-7)', async () => {
    const { project: p, approval, ba, orch, userId, organizationId } = await planned();
    const result = await tx((db) => decideApproval(db, { organizationId, approvalId: approval.id, userId, decision: 'approve', queue: orch.queue }));
    expect(result).toMatchObject({ changed: true });
    expect(await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({
      status: 'approved',
      decidedById: userId,
      decidedAt: expect.any(Date),
    });
    expect((await task(ba.id)).status).toBe('queued');
    await orch.drain();
    expect((await task(ba.id)).status).toBe('succeeded');
    expect((await project(p.id)).status).toBe('completed');
  });

  it('cancels the delegated work when rejected and completes the project (AC-8)', async () => {
    const { project: p, approval, ba, orch, userId, organizationId } = await planned();
    await tx((db) => decideApproval(db, { organizationId, approvalId: approval.id, userId, decision: 'reject', reason: 'Too broad', queue: orch.queue }));
    expect(await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).toMatchObject({ status: 'rejected', reason: 'Too broad' });
    expect(await task(ba.id)).toMatchObject({ status: 'cancelled', blockedReason: 'plan_rejected' });
    expect((await project(p.id)).status).toBe('completed');
  });

  it('is idempotent per decision and refuses the opposite one (AC-9)', async () => {
    const { approval, orch, userId, organizationId } = await planned();
    const approve = () => tx((db) => decideApproval(db, { organizationId, approvalId: approval.id, userId, decision: 'approve', queue: orch.queue }));
    await approve();
    expect(await approve()).toMatchObject({ changed: false });
    const error = await controlError(
      tx((db) => decideApproval(db, { organizationId, approvalId: approval.id, userId, decision: 'reject', reason: 'x', queue: orch.queue })),
    );
    expect(error).toMatchObject({ code: 'APPROVAL_ALREADY_DECIDED', details: { reason: 'already_decided', status: 'approved' } });
  });

  it('cancels a pending approval when the project is cancelled (AC-10, edge 2)', async () => {
    const { project: p, approval, ba, orch, userId, organizationId } = await planned();
    expect(await tx((db) => cancelProject(db, { organizationId, projectId: p.id, userId }))).toMatchObject({ status: 'cancelled' });
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('cancelled');
    expect((await task(ba.id)).status).toBe('cancelled');
    const error = await controlError(
      tx((db) => decideApproval(db, { organizationId, approvalId: approval.id, userId, decision: 'approve', queue: orch.queue })),
    );
    expect(error.code).toBe('APPROVAL_ALREADY_DECIDED');
  });

  it('keeps approved tasks waiting while the project is paused (edge 1)', async () => {
    const { project: p, approval, ba, orch, userId, organizationId } = await planned();
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    await tx((db) => decideApproval(db, { organizationId, approvalId: approval.id, userId, decision: 'approve', queue: orch.queue }));
    await orch.drain();
    expect(await task(ba.id)).toMatchObject({ status: 'queued', attempts: 0 });
  });

  it('rejects a plan while the project is paused: the plan is cancelled and the project completes', async () => {
    const { project: p, approval, ba, orch, userId, organizationId } = await planned();
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    await tx((db) => decideApproval(db, { organizationId, approvalId: approval.id, userId, decision: 'reject', reason: 'Not now', queue: orch.queue }));
    expect(await task(ba.id)).toMatchObject({ status: 'cancelled', blockedReason: 'plan_rejected' });
    expect(await project(p.id)).toMatchObject({ status: 'completed', pausedAt: null, pausedReason: null });
  });

  it('creates no approval when no delegation is runnable (A-10)', async () => {
    const { project: p, orch } = await setup({ ba: null, pm: null, el: null, org: { requirePlanApproval: true } });
    await orch.drain();
    expect(await prisma.approval.count({ where: { subjectId: p.id } })).toBe(0);
    expect((await project(p.id)).status).toBe('failed');
  });

  it('returns NOT_FOUND for another organization’s approval', async () => {
    const { approval, orch } = await planned();
    const other = await createCompany(prisma);
    const error = await controlError(
      tx((db) =>
        decideApproval(db, { organizationId: other.organizationId, approvalId: approval.id, userId: other.userId, decision: 'approve', queue: orch.queue }),
      ),
    );
    expect(error.code).toBe('NOT_FOUND');
  });
});

describe('retry', () => {
  async function failedProject(options: Parameters<typeof createCompany>[1] = {}) {
    // The CEO succeeds, the BA fails validation twice (not retryable) → task failed, PM dependent blocked, project failed.
    const transport = new FakeTransport({ respond: (req) => (req.outputSchemaId === 'ceo.delegation' ? { kind: 'fixture' } : { kind: 'invalid' }) });
    const ctx = await setup(options, orchestrator(transport));
    await ctx.orch.drain();
    const ba = await prisma.task.findFirstOrThrow({ where: { projectId: ctx.project.id, assigneeRole: 'BUSINESS_ANALYST' } });
    return { ...ctx, ba, transport };
  }

  it('re-queues a failed task on its existing job, reopening the project (AC-11)', async () => {
    const { project: p, ba, orch, organizationId } = await failedProject();
    expect(ba.status).toBe('failed');
    expect((await project(p.id)).status).toBe('failed');
    const jobBefore = await prisma.job.findUniqueOrThrow({ where: { idempotencyKey: `task:${ba.id}` } });

    const result = await tx((db) => retryTask(db, { organizationId, taskId: ba.id, defaultDailyLimitUsd: '5.00', queue: orch.queue }));
    expect(result).toMatchObject({ changed: true, projectReopened: true });
    const jobAfter = await prisma.job.findUniqueOrThrow({ where: { idempotencyKey: `task:${ba.id}` } });
    expect(jobAfter).toMatchObject({ id: jobBefore.id, status: 'queued', attempts: 0, lastError: null });
    expect(await task(ba.id)).toMatchObject({ status: 'queued', blockedReason: null, finishedAt: null, attempts: 1, maxAttempts: 4 });
    expect(await project(p.id)).toMatchObject({ status: 'active', completedAt: null });
    expect(await tx((db) => retryTask(db, { organizationId, taskId: ba.id, defaultDailyLimitUsd: '5.00', queue: orch.queue }))).toMatchObject({
      changed: false,
    });
  });

  it('parks the job of a task retried in a paused project until resume (CR-6)', async () => {
    const { project: p, ba, orch, organizationId, userId } = await failedProject();
    await prisma.project.update({ where: { id: p.id }, data: { status: 'active', completedAt: null } });
    await tx((db) => pauseProject(db, { organizationId, projectId: p.id, userId }));
    await tx((db) => retryTask(db, { organizationId, taskId: ba.id, defaultDailyLimitUsd: '5.00', queue: orch.queue }));
    const parked = await prisma.job.findUniqueOrThrow({ where: { idempotencyKey: `task:${ba.id}` } });
    expect(parked.runAfter.getTime() - Date.now()).toBeGreaterThan(50 * 60_000);
    expect(await orch.claim(1)).toEqual([]);
    await tx((db) => resumeProject(db, { organizationId, projectId: p.id }));
    const due = await prisma.job.findUniqueOrThrow({ where: { idempotencyKey: `task:${ba.id}` } });
    expect(due.runAfter.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
  });

  it('reopens transitive dependents blocked on the retried task', async () => {
    const output = {
      summary: 'Chain.',
      delegations: [
        { key: 'a', role: 'BUSINESS_ANALYST', title: 'A', objective: 'o', acceptanceCriteria: ['c'], dependsOn: [] },
        { key: 'b', role: 'PRODUCT_MANAGER', title: 'B', objective: 'o', acceptanceCriteria: ['c'], dependsOn: ['a'] },
        { key: 'c', role: 'ENGINEERING_LEAD', title: 'C', objective: 'o', acceptanceCriteria: ['c'], dependsOn: ['b'] },
      ],
    };
    const transport = new FakeTransport({
      respond: (req) => (req.outputSchemaId === 'ceo.delegation' ? { kind: 'output', output } : { kind: 'invalid' }),
    });
    const { orch, project: p, organizationId } = await setup({}, orchestrator(transport));
    await orch.drain();
    const byKey = async (key: string) => prisma.task.findFirstOrThrow({ where: { projectId: p.id, delegationKey: key } });
    expect((await byKey('a')).status).toBe('failed');
    expect(await byKey('c')).toMatchObject({ status: 'blocked', blockedReason: 'dependency_not_satisfiable' });
    const a = await byKey('a');
    const result = await tx((db) => retryTask(db, { organizationId, taskId: a.id, defaultDailyLimitUsd: '5.00', queue: orch.queue }));
    expect(result.reopenedTaskIds).toHaveLength(2);
    expect((await byKey('b')).status).toBe('pending');
    expect(await byKey('c')).toMatchObject({ status: 'pending', blockedReason: null, finishedAt: null });
  });

  it('retries a budget-blocked task once the agent is back under its limit', async () => {
    const { orch, task: t, ceo, organizationId } = await setup({ ceo: { maxTokensPerRun: 100 } });
    await orch.drain();
    expect(await task(t.id)).toMatchObject({ status: 'blocked', blockedReason: 'budget_exceeded' });
    // Suspended → refused until an admin re-enables it.
    expect((await controlError(tx((db) => retryTask(db, { organizationId, taskId: t.id, defaultDailyLimitUsd: '5.00', queue: orch.queue })))).code).toBe(
      'AGENT_UNAVAILABLE',
    );
    await prisma.agent.update({ where: { id: ceo.id }, data: { enabled: true, suspendedAt: null, suspendedReason: null } });
    expect(await tx((db) => retryTask(db, { organizationId, taskId: t.id, defaultDailyLimitUsd: '5.00', queue: orch.queue }))).toMatchObject({ changed: true });
    expect((await task(t.id)).status).toBe('queued');
  });

  it('refuses each ineligible case with its code and reason (AC-12)', async () => {
    const retry = (organizationId: string, taskId: string, defaultDailyLimitUsd: string | null = '5.00') =>
      controlError(tx((db) => retryTask(db, { organizationId, taskId, defaultDailyLimitUsd })));

    const archived = await failedProject();
    await prisma.agent.update({ where: { id: archived.ba.assigneeAgentId! }, data: { archivedAt: new Date() } });
    const archivedError = await retry(archived.organizationId, archived.ba.id);
    expect(archivedError).toMatchObject({ code: 'AGENT_UNAVAILABLE', details: { reason: 'agent_unavailable', agentState: 'archived' } });
    expect(archivedError.message).toBe('This agent is archived. Assign the work to another agent.');

    const disabled = await failedProject();
    await prisma.agent.update({ where: { id: disabled.ba.assigneeAgentId! }, data: { enabled: false } });
    const disabledError = await retry(disabled.organizationId, disabled.ba.id);
    expect(disabledError).toMatchObject({ details: { agentState: 'disabled' } });
    expect(disabledError.message).toBe('The assigned agent is disabled. Enable the agent first.');

    // No assignee (startRun blocks such a task agent_unavailable): not "archived" (CR-11).
    const unassigned = await failedProject();
    await prisma.task.update({ where: { id: unassigned.ba.id }, data: { assigneeAgentId: null } });
    const unassignedError = await retry(unassigned.organizationId, unassigned.ba.id);
    expect(unassignedError).toMatchObject({ code: 'AGENT_UNAVAILABLE', details: { reason: 'agent_unavailable', agentState: 'unassigned' } });
    expect(unassignedError.message).toBe('No agent can take this task. Assign the work to an enabled agent.');

    // An agent without a current configuration version cannot run either.
    const unconfigured = await failedProject();
    await prisma.agent.update({ where: { id: unconfigured.ba.assigneeAgentId! }, data: { currentConfigVersionId: null } });
    expect((await retry(unconfigured.organizationId, unconfigured.ba.id)).details).toMatchObject({ agentState: 'unassigned' });

    // The BA spent 0.018 on its two calls; lowering its limit below that leaves it over without a suspension.
    const overAgent = await failedProject();
    await prisma.agentConfigVersion.updateMany({ where: { agentId: overAgent.ba.assigneeAgentId! }, data: { dailyCostLimitUsd: '0.01' } });
    expect((await retry(overAgent.organizationId, overAgent.ba.id)).code).toBe('AGENT_BUDGET_EXCEEDED');

    const overOrg = await failedProject({ org: { dailyCostLimitUsd: '0.01' } });
    expect((await retry(overOrg.organizationId, overOrg.ba.id)).code).toBe('ORG_BUDGET_EXCEEDED');

    const cancelled = await failedProject();
    await prisma.project.update({ where: { id: cancelled.project.id }, data: { status: 'cancelled' } });
    expect((await retry(cancelled.organizationId, cancelled.ba.id)).code).toBe('PROJECT_CANCELLED');

    const succeeded = await failedProject();
    expect(await retry(succeeded.organizationId, succeeded.task.id)).toMatchObject({ code: 'TASK_NOT_RETRYABLE', details: { reason: 'status' } });
    const pm = await prisma.task.findFirstOrThrow({ where: { projectId: succeeded.project.id, assigneeRole: 'PRODUCT_MANAGER' } });
    expect(await retry(succeeded.organizationId, pm.id)).toMatchObject({ code: 'TASK_NOT_RETRYABLE', details: { reason: 'blocked_reason' } });

    const capped = await failedProject();
    for (let i = 0; i < 5; i++) {
      await createProject(prisma, { organizationId: capped.organizationId, userId: capped.userId, ceoId: capped.ceo.id, queue: uniqueQueue() });
    }
    expect((await retry(capped.organizationId, capped.ba.id)).code).toBe('TOO_MANY_ACTIVE_PROJECTS');

    const other = await createCompany(prisma);
    expect((await retry(other.organizationId, capped.ba.id)).code).toBe('NOT_FOUND');
  });
});

describe('organization daily limit', () => {
  it('blocks a run before any call without suspending the agent (AC-13)', async () => {
    const transport = new FakeTransport();
    const { orch, task: t, ceo, organizationId, userId } = await setup({ org: { dailyCostLimitUsd: '1.00' } }, orchestrator(transport));
    const other = await createAgent(prisma, { organizationId, userId, departmentId: ceo.departmentId }, { role: 'QA', name: 'Spender' });
    await seedSpend(prisma, { organizationId, userId, agentId: other.id, costUsd: '1.000000' });
    await orch.drain();
    expect(transport.requests).toHaveLength(0);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: t.id } });
    expect(run.status).toBe('budget_exceeded');
    expect(await task(t.id)).toMatchObject({ status: 'blocked', blockedReason: 'org_budget_exceeded' });
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: ceo.id } })).toMatchObject({ enabled: true, suspendedAt: null });
    const blocked = await prisma.agentEvent.findFirstOrThrow({ where: { runId: run.id, type: 'budget.blocked' } });
    expect(blocked.payload).toMatchObject({ phase: 'pre', scope: 'organization' });
  });

  it('caps the transport at what the organization limit leaves (AC-15)', async () => {
    const transport = new FakeTransport();
    const { orch, organizationId, userId, ceo } = await setup({ ceo: { dailyCostLimitUsd: '5.00' }, org: { dailyCostLimitUsd: '1.00' } }, orchestrator(transport));
    const other = await createAgent(prisma, { organizationId, userId, departmentId: ceo.departmentId }, { role: 'QA', name: 'Spender' });
    await seedSpend(prisma, { organizationId, userId, agentId: other.id, costUsd: '0.900000' });
    const [job] = await orch.claim(1);
    await orch.process(job!);
    expect(transport.requests[0]?.maxBudgetUsd).toBe('0.100000');
  });

  it('splits the organization remainder among concurrent run starts instead of granting it to each (sec M3)', async () => {
    const transport = new FakeTransport();
    const orch = orchestrator(transport);
    const { organizationId, userId, ceo } = await setup({ ceo: { dailyCostLimitUsd: '5.00' }, org: { dailyCostLimitUsd: '1.00' } }, orch);
    await createProject(prisma, { organizationId, userId, ceoId: ceo.id, queue: orch.queue });
    const other = await createAgent(prisma, { organizationId, userId, departmentId: ceo.departmentId }, { role: 'QA', name: 'Spender' });
    await seedSpend(prisma, { organizationId, userId, agentId: other.id, costUsd: '0.900000' });
    const jobs = await orch.claim(2);
    expect(jobs).toHaveLength(2);
    const started = await Promise.all(jobs.map((job) => orch.startRun(job)));
    const budgets = started.map((run) => (run.kind === 'started' ? run.budgetUsd : run.kind)).sort();
    // Serialized on the organization row: the second start sees the first one running and gets half of what is left.
    expect(budgets).toEqual(['0.050000', '0.100000']);
  });

  it('takes the organization lock only when the organization has a limit (perf F2)', async () => {
    const holdOrgLock = async (organizationId: string) => {
      let release!: () => void;
      const released = new Promise<void>((resolve) => (release = resolve));
      let locked!: () => void;
      const isLocked = new Promise<void>((resolve) => (locked = resolve));
      const holder = prisma.$transaction(async (db) => {
        await db.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR NO KEY UPDATE`;
        locked();
        await released;
      });
      await isLocked;
      return { release: async () => (release(), await holder) };
    };

    const unlimited = await setup();
    const lockA = await holdOrgLock(unlimited.organizationId);
    try {
      const [job] = await unlimited.orch.claim(1);
      // Completes while another transaction holds the organization row.
      expect((await unlimited.orch.startRun(job!)).kind).toBe('started');
    } finally {
      await lockA.release();
    }

    const limited = await setup({ org: { dailyCostLimitUsd: '10.00' } });
    const lockB = await holdOrgLock(limited.organizationId);
    const [job] = await limited.orch.claim(1);
    let done = false;
    const starting = limited.orch.startRun(job!).then((r) => ((done = true), r));
    await new Promise((resolve) => setTimeout(resolve, 300));
    expect(done).toBe(false);
    await lockB.release();
    expect((await starting).kind).toBe('started');
  });

  it('defers a start whose organization gained a limit after the unlocked peek, spending no attempt (sec S1)', async () => {
    const transport = new FakeTransport();
    const { orch, project: p, task: t, job, organizationId } = await setup({}, orchestrator(transport));
    const [claimed] = await orch.claim(1);
    // Hold the project row so startRun stops at lockProject, after its peek saw no limit.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    const holder = prisma.$transaction(async (db) => {
      await db.$queryRaw`SELECT id FROM "Project" WHERE id = ${p.id}::uuid FOR NO KEY UPDATE`;
      locked();
      await released;
    });
    await isLocked;
    const starting = orch.startRun(claimed!);
    await new Promise((resolve) => setTimeout(resolve, 300));
    await prisma.organization.update({ where: { id: organizationId }, data: { dailyCostLimitUsd: '10.00' } });
    release();
    await holder;
    expect((await starting).kind).toBe('deferred');
    expect(await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'queued', attempts: 0 });
    expect(await prisma.agentRun.count({ where: { taskId: t.id } })).toBe(0);
    expect(transport.requests).toHaveLength(0);
    // The next claim takes the organization lock in order and starts normally.
    await makeDue(orch.queue);
    const [again] = await orch.claim(1);
    expect((await orch.startRun(again!)).kind).toBe('started');
  });

  it('keeps the crossing run’s output and pauses every active project (AC-14)', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'fixture', costUsd: '0.020000' }) });
    const { orch, project: p, task: t, organizationId, userId, ceo } = await setup(
      { ba: null, org: { dailyCostLimitUsd: '0.01' } },
      orchestrator(transport),
    );
    const second = await createProject(prisma, { organizationId, userId, ceoId: ceo.id, queue: uniqueQueue() });
    // Armed before the run, so the event cannot slip past between the commit and the check.
    const limitEvent = notification((n) => n.type === 'budget.org_limit' && n.organizationId === organizationId);
    limitEvent.catch(() => undefined); // Reported where it is awaited; never an unhandled rejection if the test fails earlier.
    const [job] = await orch.claim(1);
    await orch.process(job!);
    expect(await task(t.id)).toMatchObject({ status: 'succeeded' });
    expect((await project(second.project.id))).toMatchObject({ status: 'paused', pausedReason: 'org_budget_exceeded', pausedById: null });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: second.job.id } })).runAfter.getTime() - Date.now()).toBeGreaterThan(50 * 60_000);
    const audits = await prisma.auditLog.findMany({ where: { organizationId, action: 'project.paused' } });
    expect(audits.map((a) => a.targetId)).toContain(second.project.id);
    expect(audits.every((a) => a.actorUserId === null && (a.metadata as { reason?: string }).reason === 'org_daily_limit')).toBe(true);
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: ceo.id } })).toMatchObject({ enabled: true });
    expect(['paused', 'failed']).toContain((await project(p.id)).status);
    expect(await limitEvent).toMatchObject({ v: 1, status: 'reached' });
    expect(disconnects).toBe(0);
  });
});

describe('notifications', () => {
  it('emits task status changes of a run after commit', async () => {
    const { orch, task: t, organizationId } = await setup();
    await orch.drain();
    const statuses = await waitFor(
      () => notifications.filter((n) => n.type === 'task.status' && n.taskId === t.id).map((n) => n.status),
      (list) => list.includes('succeeded'),
    );
    expect(statuses).toEqual(expect.arrayContaining(['running', 'succeeded']));
    expect(notifications.filter((n) => n.organizationId === organizationId).every((n) => !('output' in n) && !('brief' in n))).toBe(true);
  });
});

describe('createDelegatedTasks', () => {
  it('inserts tasks and dependencies in bulk (AC-30)', async () => {
    const { project: p, task: t, ceo, organizationId } = await setup();
    const delegations = Array.from({ length: 10 }, (_, i) => ({
      key: `k${i}`,
      role: 'BUSINESS_ANALYST' as const,
      title: `T${i}`,
      objective: 'o',
      acceptanceCriteria: ['c'],
      dependsOn: i === 0 ? [] : [`k${i - 1}`],
    }));
    const calls: string[] = [];
    await prisma.$transaction(async (db) => {
      const counting = new Proxy(db, {
        get(target, model: string) {
          const delegate = Reflect.get(target, model) as unknown;
          if (model !== 'task' && model !== 'taskDependency') return delegate;
          return new Proxy(delegate as object, {
            get(inner, method: string) {
              const fn = Reflect.get(inner, method) as unknown;
              if (typeof fn !== 'function') return fn;
              return (...args: unknown[]) => {
                if (method.startsWith('create')) calls.push(`${model}.${method}`);
                return (fn as (...a: unknown[]) => unknown).apply(inner, args);
              };
            },
          });
        },
      });
      await createDelegatedTasks(counting, { organizationId, projectId: p.id, parentTaskId: t.id, ceoAgentId: ceo.id, output: { summary: 's', delegations } });
    });
    expect(calls).toEqual(['task.createManyAndReturn', 'taskDependency.createMany']);
    expect(await prisma.task.count({ where: { parentTaskId: t.id } })).toBe(10);
    expect(await prisma.taskDependency.count({ where: { task: { parentTaskId: t.id } } })).toBe(9);
  });
});

describe('Phase 5 retry extension (REQ-17, AC-13)', () => {
  /** A finished Phase 4 project: an Eng Lead task with a QA child blocked for Phase 5 and a FE child waiting on it. */
  async function phase4Project() {
    const ctx = await setup();
    await ctx.orch.drain();
    const el = await prisma.task.findFirstOrThrow({ where: { projectId: ctx.project.id, assigneeRole: 'ENGINEERING_LEAD' } });
    const ceoTask = await prisma.task.findFirstOrThrow({ where: { projectId: ctx.project.id, assigneeRole: 'CEO' } });
    const base = { organizationId: ctx.organizationId, projectId: ctx.project.id, objective: 'o', acceptanceCriteria: ['c'], finishedAt: new Date() };
    const qaTask = await prisma.task.create({
      data: { ...base, parentTaskId: el.id, title: 'QA', assigneeRole: 'QA', delegationKey: 'qa', status: 'blocked', blockedReason: 'role_not_runnable_until_phase_5' },
    });
    const fe = await createAgent(prisma, { organizationId: ctx.organizationId, userId: ctx.userId, departmentId: ctx.departmentId }, { role: 'FRONTEND' });
    const feTask = await prisma.task.create({
      data: { ...base, parentTaskId: el.id, title: 'Web', assigneeRole: 'FRONTEND', assigneeAgentId: fe.id, outputSchemaId: 'engineer.code_change', delegationKey: 'web', status: 'blocked', blockedReason: 'dependency_not_runnable_until_phase_5' },
    });
    await prisma.taskDependency.create({ data: { organizationId: ctx.organizationId, taskId: feTask.id, dependsOnTaskId: qaTask.id } });
    const ceoSecurity = await prisma.task.create({
      data: { ...base, parentTaskId: ceoTask.id, title: 'Audit', assigneeRole: 'SECURITY', delegationKey: 'security-audit', status: 'blocked', blockedReason: 'role_not_runnable_until_phase_5' },
    });
    await prisma.project.update({ where: { id: ctx.project.id }, data: { status: 'completed', completedAt: new Date() } });
    return { ...ctx, qaTask, feTask, ceoSecurity };
  }
  const retry = (ctx: { organizationId: string; orch: Orchestrator }, taskId: string) =>
    tx((db) => retryTask(db, { organizationId: ctx.organizationId, taskId, defaultDailyLimitUsd: '5.00', queue: ctx.orch.queue }));

  it('assigns the role’s agent and schema, queues the task, reopens its dependent and the project', async () => {
    const ctx = await phase4Project();
    // The dependent first: its dependency has not succeeded.
    const early = await controlError(retry(ctx, ctx.feTask.id));
    expect(early).toMatchObject({ code: 'TASK_NOT_RETRYABLE', details: { reason: 'dependencies_not_done' } });
    // Without a QA agent: 409 AGENT_UNAVAILABLE unassigned.
    expect(await controlError(retry(ctx, ctx.qaTask.id))).toMatchObject({ code: 'AGENT_UNAVAILABLE', details: { agentState: 'unassigned' } });
    const qa = await createAgent(prisma, { organizationId: ctx.organizationId, userId: ctx.userId, departmentId: ctx.departmentId }, { role: 'QA' });
    const result = await retry(ctx, ctx.qaTask.id);
    expect(result).toMatchObject({ changed: true, projectReopened: true, reopenedTaskIds: [ctx.feTask.id] });
    expect(await task(ctx.qaTask.id)).toMatchObject({ status: 'queued', assigneeAgentId: qa.id, outputSchemaId: 'engineer.code_change', blockedReason: null });
    expect(await task(ctx.feTask.id)).toMatchObject({ status: 'pending', blockedReason: null });
    expect((await project(ctx.project.id)).status).toBe('active');
  });

  it('refuses a CEO-delegated SECURITY row (not_engineering_task)', async () => {
    const ctx = await phase4Project();
    await createAgent(prisma, { organizationId: ctx.organizationId, userId: ctx.userId, departmentId: ctx.departmentId }, { role: 'SECURITY' });
    expect(await controlError(retry(ctx, ctx.ceoSecurity.id))).toMatchObject({ code: 'TASK_NOT_RETRYABLE', details: { reason: 'not_engineering_task' } });
  });
});

describe('defect resolution (REQ-59)', () => {
  it('resolves a non-blocking defect once, refuses another status and blocking defects', async () => {
    const ctx = await setup();
    await ctx.orch.drain();
    const run = await prisma.agentRun.findFirstOrThrow({ where: { projectId: ctx.project.id } });
    const repo = await prisma.repository.create({ data: { organizationId: ctx.organizationId, projectId: ctx.project.id, provider: 'local', name: ctx.project.id, templateVersion: 2 } });
    const defect = (blocking: boolean) =>
      prisma.defect.create({
        data: {
          organizationId: ctx.organizationId, projectId: ctx.project.id, repositoryId: repo.id, taskId: run.taskId, runId: run.id, source: 'secrets', severity: blocking ? 'high' : 'low',
          category: 'secrets', title: 't', description: 'd', recommendation: 'r', fingerprint: (blocking ? 'b' : 'a').repeat(64), blocking, remediable: false,
        },
      });
    const low = await defect(false);
    const high = await defect(true);
    const input = { organizationId: ctx.organizationId, userId: ctx.userId, reason: 'Known test fixture' };
    expect(await tx((db) => resolveDefect(db, { ...input, defectId: low.id, status: 'accepted' }))).toMatchObject({ changed: true, severity: 'low', source: 'secrets' });
    expect(await prisma.defect.findUniqueOrThrow({ where: { id: low.id } })).toMatchObject({ status: 'accepted', resolvedById: ctx.userId, resolutionReason: 'Known test fixture' });
    expect(await tx((db) => resolveDefect(db, { ...input, defectId: low.id, status: 'accepted' }))).toMatchObject({ changed: false });
    expect(await controlError(tx((db) => resolveDefect(db, { ...input, defectId: low.id, status: 'wont_fix' })))).toMatchObject({ code: 'CONFLICT', details: { reason: 'defect_already_resolved' } });
    expect(await controlError(tx((db) => resolveDefect(db, { ...input, defectId: high.id, status: 'accepted' })))).toMatchObject({ code: 'DEFECT_DECIDED_BY_APPROVAL' });
    const other = await createCompany(prisma);
    expect(await controlError(tx((db) => resolveDefect(db, { ...input, organizationId: other.organizationId, defectId: low.id, status: 'accepted' })))).toMatchObject({ code: 'NOT_FOUND' });
  });
});
