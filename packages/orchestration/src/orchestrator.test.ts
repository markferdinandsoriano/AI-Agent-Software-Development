import { afterAll, describe, expect, it } from 'vitest';
import { FakeTransport, type FakeReply } from '@aico/agent-runtime';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { createLogger } from '@aico/observability';
import { EVENT_PAYLOAD_MAX_BYTES } from '@aico/observability';
import { createAgent, createCompany, createProject, planningOnly, seedSpend, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import { backoffMs } from './backoff.ts';
import { Orchestrator } from './orchestrator.ts';
import { createDelegatedTasks } from './workflow.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());
const logger = createLogger({ name: 'test', level: 'silent' });

function orchestrator(transport = new FakeTransport(), overrides: Partial<ConstructorParameters<typeof Orchestrator>[0]> = {}) {
  return new Orchestrator({ prisma, transport, artifactStore: testArtifactStore(), logger, queue: uniqueQueue(), workerId: 'w1', ...overrides });
}

const replies =
  (...list: FakeReply[]) =>
  (_req: unknown, i: number) =>
    list[i] ?? list.at(-1)!;

async function setup(options: Parameters<typeof createCompany>[1] = {}, orch = orchestrator()) {
  const company = await createCompany(prisma, options);
  const created = await createProject(prisma, {
    organizationId: company.organizationId,
    userId: company.userId,
    ceoId: company.ceo.id,
    queue: orch.queue,
  });
  return { ...company, ...created, orch };
}

/** Lets a job whose backoff is pending run now (tests do not wait for real backoff). */
async function makeDue(queue: string) {
  await prisma.job.updateMany({ where: { queue, status: 'queued' }, data: { runAfter: new Date(Date.now() - 1000) } });
}

describe('job queue', () => {
  it('lets exactly one of many concurrent claimers lease a job', async () => {
    const { orch, job } = await setup();
    const claimers = Array.from({ length: 8 }, (_, i) => orch.withWorkerId(`w${i}`));
    const results = await Promise.all(claimers.map((c) => c.claim(1)));
    const claimed = results.flat();
    expect(claimed).toHaveLength(1);
    expect(claimed[0]?.id).toBe(job.id);
    expect(await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'leased', attempts: 1 });
  });

  it('never double-claims across many jobs and claimers', async () => {
    const orch = orchestrator();
    for (let i = 0; i < 6; i++) await setup({}, orch);
    const results = await Promise.all(Array.from({ length: 6 }, (_, i) => orch.withWorkerId(`w${i}`).claim(2)));
    const ids = results.flat().map((job) => job.id);
    expect(ids).toHaveLength(6);
    expect(new Set(ids).size).toBe(6);
  });

  it('renews a held lease and reports a lost one', async () => {
    const { orch } = await setup();
    const [job] = await orch.claim(1);
    expect(await orch.heartbeat(job!)).toBe('held');
    expect(await orch.heartbeat({ ...job!, leaseToken: '00000000-0000-4000-8000-000000000000' })).toBe('lost');
  });
});

describe('project kickoff workflow', () => {
  it('runs CEO, BA, PM and Eng Lead in dependency order and completes the project (fake transport, AC-4)', async () => {
    const transport = new FakeTransport({ respond: planningOnly() });
    const { orch, project, task, organizationId } = await setup({}, orchestrator(transport));
    await orch.drain();

    expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).toMatchObject({ status: 'completed' });
    const delegated = await prisma.task.findMany({ where: { projectId: project.id, parentTaskId: task.id }, orderBy: { id: 'asc' } });
    expect(delegated.map((t) => [t.assigneeRole, t.status, t.blockedReason])).toEqual([
      ['ENGINEERING_LEAD', 'succeeded', null],
      ['PRODUCT_MANAGER', 'succeeded', null],
      ['BUSINESS_ANALYST', 'succeeded', null],
      ['SECURITY', 'blocked', 'role_not_runnable_until_phase_5'],
    ]);
    const [elTask, pmTask, baTask] = delegated;
    expect(baTask).toMatchObject({ parentTaskId: task.id, delegationKey: 'requirements' });
    expect(baTask!.output).toMatchObject({ functionalRequirements: expect.any(Array) });
    // Precedence edges (AC-2): PM → BA, EL → BA and PM, although the CEO listed them in reverse with no dependencies.
    const deps = async (id: string) => (await prisma.taskDependency.findMany({ where: { taskId: id } })).map((d) => d.dependsOnTaskId).sort();
    expect(await deps(pmTask!.id)).toEqual([baTask!.id]);
    expect(await deps(elTask!.id)).toEqual([baTask!.id, pmTask!.id].sort());
    // Runs happened in precedence order.
    expect(transport.requests.map((r) => r.outputSchemaId)).toEqual([
      'ceo.delegation',
      'business_analyst.requirements',
      'product_manager.backlog',
      'engineering_lead.technical_plan',
    ]);
    // No new row uses the Phase 2 reason.
    expect(await prisma.task.count({ where: { projectId: project.id, blockedReason: 'role_not_runnable_until_phase_3' } })).toBe(0);

    const runs = await prisma.agentRun.findMany({ where: { projectId: project.id } });
    expect(runs.map((r) => r.status)).toEqual(['succeeded', 'succeeded', 'succeeded', 'succeeded']);
    expect(runs.every((r) => r.idempotencyKey === `task:${r.taskId}` && r.transport === 'fake')).toBe(true);
    expect(await prisma.costRecord.count({ where: { projectId: project.id } })).toBe(4);
    expect((await prisma.job.findMany({ where: { queue: orch.queue }, select: { status: true } })).every((j) => j.status === 'done')).toBe(true);
    // The BA prompt carries the brief and the CEO plan as data.
    expect(transport.requests[1]?.prompt).toContain('Build a small todo app.');

    const events = await prisma.agentEvent.findMany({ where: { organizationId } });
    expect(new Set(events.map((e) => e.type))).toEqual(
      new Set(['run.started', 'model.call', 'model.result', 'output.validated', 'run.finished', 'artifact.created']),
    );
    for (const event of events) {
      expect(event.traceId).toMatch(/^[0-9a-f]{32}$/);
      expect(runs.map((r) => r.id)).toContain(event.runId);
    }
  });

  it('completes after the root task when the CEO delegates nothing', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'output', output: { summary: 'Nothing needed.', delegations: [] } }) });
    const { orch, project } = await setup({}, orchestrator(transport));
    await orch.drain();
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('completed');
  });

  it('blocks BA work without an eligible BA and fails the project', async () => {
    const { orch, project } = await setup({ ba: null });
    await orch.drain();
    const role = (assigneeRole: 'BUSINESS_ANALYST' | 'PRODUCT_MANAGER') => prisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole } });
    expect(await role('BUSINESS_ANALYST')).toMatchObject({ status: 'blocked', blockedReason: 'no_eligible_agent' });
    expect(await role('PRODUCT_MANAGER')).toMatchObject({ status: 'blocked', blockedReason: 'dependency_not_satisfiable' });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
  });

  it('blocks PM work without an eligible PM and fails the project, keeping the requirements (A-18)', async () => {
    const { orch, project } = await setup({ pm: null });
    await orch.drain();
    expect(await prisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole: 'PRODUCT_MANAGER' } })).toMatchObject({
      status: 'blocked',
      blockedReason: 'no_eligible_agent',
    });
    expect(await prisma.artifact.count({ where: { projectId: project.id, kind: 'requirements' } })).toBe(1);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
  });

  it('blocks a task whose dependency can never succeed', async () => {
    const transport = new FakeTransport({
      respond: (req) => (req.outputSchemaId === 'business_analyst.requirements' ? { kind: 'invalid' } : { kind: 'fixture' }),
    });
    const { orch, project } = await setup({}, orchestrator(transport));
    await orch.drain();
    const byRole = (assigneeRole: 'BUSINESS_ANALYST' | 'PRODUCT_MANAGER' | 'ENGINEERING_LEAD') =>
      prisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole } });
    expect((await byRole('BUSINESS_ANALYST')).status).toBe('failed');
    expect(await byRole('PRODUCT_MANAGER')).toMatchObject({ status: 'blocked', blockedReason: 'dependency_not_satisfiable' });
    expect(await byRole('ENGINEERING_LEAD')).toMatchObject({ status: 'blocked', blockedReason: 'dependency_not_satisfiable' });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
  });

  it('assigns the oldest eligible BA when there are several', async () => {
    const company = await createCompany(prisma);
    await createAgent(prisma, company, { role: 'BUSINESS_ANALYST', name: 'Second BA' });
    const orch = orchestrator();
    const { project } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: orch.queue });
    await orch.drain();
    const ba = await prisma.task.findFirstOrThrow({ where: { projectId: project.id, assigneeRole: 'BUSINESS_ANALYST' } });
    expect(ba.assigneeAgentId).toBe(company.ba!.id);
  });

  it('pins each run to the configuration version current at its start', async () => {
    const { orch, ceo, task, userId, organizationId } = await setup();
    const v2 = await prisma.agentConfigVersion.create({
      data: {
        agentId: ceo.id,
        organizationId,
        version: 2,
        provider: 'anthropic',
        model: 'claude-sonnet-5-5',
        systemInstructions: 'v2',
        capabilities: [],
        createdById: userId,
      },
    });
    await prisma.agent.update({ where: { id: ceo.id }, data: { currentConfigVersionId: v2.id } });
    await orch.drain();
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(run).toMatchObject({ agentConfigVersionId: v2.id, model: 'claude-sonnet-5-5' });
  });

  it('caps event payloads and stores a long prompt truncated with its hash', async () => {
    const company = await createCompany(prisma);
    const orch = orchestrator();
    const { task } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: orch.queue, brief: 'b'.repeat(20_000) });
    await orch.drain();
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    const events = await prisma.agentEvent.findMany({ where: { runId: run.id } });
    for (const event of events) {
      expect(event.organizationId).toBe(company.organizationId);
      expect(Buffer.byteLength(JSON.stringify(event.payload))).toBeLessThanOrEqual(EVENT_PAYLOAD_MAX_BYTES);
    }
    const call = events.find((e) => e.type === 'model.call')!.payload as { prompt: { truncated: boolean; sha256: string } };
    expect(call.prompt).toMatchObject({ truncated: true, sha256: expect.stringMatching(/^[0-9a-f]{64}$/) });
  });
});

describe('createDelegatedTasks', () => {
  it('writes each dependency once even if the plan repeats it', async () => {
    const { project, task, ceo, organizationId } = await setup();
    const delegation = { role: 'BUSINESS_ANALYST' as const, title: 't', objective: 'o', acceptanceCriteria: ['c'] };
    await prisma.$transaction((tx) =>
      createDelegatedTasks(tx, {
        organizationId,
        projectId: project.id,
        parentTaskId: task.id,
        ceoAgentId: ceo.id,
        output: { summary: 's', delegations: [{ ...delegation, key: 'a', dependsOn: [] }, { ...delegation, key: 'b', dependsOn: ['a', 'a'] }] },
      }),
    );
    const b = await prisma.task.findFirstOrThrow({ where: { projectId: project.id, delegationKey: 'b' } });
    expect(await prisma.taskDependency.count({ where: { taskId: b.id } })).toBe(1);
  });
});

describe('validation', () => {
  it('accepts the corrected output after one invalid output, recording both calls', async () => {
    const { orch, task } = await setup({}, orchestrator(new FakeTransport({ respond: replies({ kind: 'invalid' }, { kind: 'fixture' }) })));
    const [job] = await orch.claim(1);
    await orch.process(job!);
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('succeeded');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(await prisma.agentEvent.count({ where: { runId: run.id, type: 'model.call' } })).toBe(2);
    expect(await prisma.costRecord.count({ where: { runId: run.id } })).toBe(2);
  });

  it('fails the task without retry when the corrective output is still invalid', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'invalid' }) });
    const { orch, task, project } = await setup({}, orchestrator(transport));
    await orch.drain();
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'failed', output: null });
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({
      status: 'failed',
      failureCategory: 'validation_error',
      retryable: false,
    });
    expect(transport.requests).toHaveLength(2);
    expect((await prisma.job.findFirstOrThrow({ where: { queue: orch.queue } })).status).toBe('dead');
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
  });

  it('treats a cyclic delegation graph as invalid output', async () => {
    const cyclic = {
      summary: 'x',
      delegations: [
        { key: 'a', role: 'BUSINESS_ANALYST', title: 'A', objective: 'o', acceptanceCriteria: ['c'], dependsOn: ['b'] },
        { key: 'b', role: 'BUSINESS_ANALYST', title: 'B', objective: 'o', acceptanceCriteria: ['c'], dependsOn: ['a'] },
      ],
    };
    const { orch, project } = await setup({}, orchestrator(new FakeTransport({ respond: replies({ kind: 'output', output: cyclic }) })));
    await orch.drain();
    expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(1);
    expect((await prisma.agentRun.findFirstOrThrow({ where: { projectId: project.id } })).failureCategory).toBe('validation_error');
  });
});

describe('retries and leases', () => {
  it('retries a model_error with backoff, then dead-letters the job and fails task and project', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'error' }) });
    const { orch, task, project } = await setup({}, orchestrator(transport));
    for (let attempt = 1; attempt <= 3; attempt++) {
      const [job] = await orch.claim(1);
      expect(job?.attempts).toBe(attempt);
      await orch.process(job!);
      const after = await prisma.job.findUniqueOrThrow({ where: { id: job!.id } });
      if (attempt < 3) {
        expect(after.status).toBe('queued');
        const delay = after.runAfter.getTime() - after.updatedAt.getTime();
        expect(Math.abs(delay - backoffMs(attempt))).toBeLessThan(1500);
        expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('queued');
        await makeDue(orch.queue);
      } else {
        expect(after).toMatchObject({ status: 'dead', lastError: expect.stringMatching(/fake error/) });
      }
    }
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'failed', attempts: 3 });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
    expect((await prisma.agentRun.findMany({ where: { taskId: task.id }, orderBy: { attempt: 'asc' } })).map((r) => r.attempt)).toEqual([1, 2, 3]);
    // Every model call is paid for, failed or not.
    expect(await prisma.costRecord.count({ where: { taskId: task.id } })).toBe(3);
  });

  it('reclaims a job whose lease expired, closing the stale run as a timeout', async () => {
    const { orch, task } = await setup();
    const [job] = await orch.claim(1);
    const started = await orch.startRun(job!);
    expect(started.kind).toBe('started');
    // The worker "crashes": its lease lapses.
    await prisma.job.update({ where: { id: job!.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    expect(await orch.reapExpiredLeases()).toBe(1);

    const stale = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id, attempt: 1 } });
    expect(stale).toMatchObject({ status: 'failed', failureCategory: 'timeout', retryable: true });
    expect(stale.failureMessage).toMatch(/lease/i);
    expect(await prisma.job.findUniqueOrThrow({ where: { id: job!.id } })).toMatchObject({ status: 'queued', leaseToken: null });

    await makeDue(orch.queue);
    const [again] = await orch.claim(1);
    expect(again).toMatchObject({ id: job!.id, attempts: 2 });
    await orch.process(again!);
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id, attempt: 2 } })).toMatchObject({ status: 'succeeded' });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('succeeded');
  });

  it('dead-letters an expired lease on its last attempt', async () => {
    const { orch, task, project } = await setup();
    await prisma.job.updateMany({ where: { queue: orch.queue }, data: { attempts: 2 } });
    const [job] = await orch.claim(1);
    await orch.startRun(job!);
    await prisma.job.update({ where: { id: job!.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    await orch.reapExpiredLeases();
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job!.id } })).status).toBe('dead');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('failed');
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
  });

  it('ignores a late completion after a reclaim, but still records its cost', async () => {
    const { orch, task, project } = await setup({ ba: null });
    const [first] = await orch.claim(1);
    const started = await orch.startRun(first!);
    if (started.kind !== 'started') throw new Error('expected a started run');
    await prisma.job.update({ where: { id: first!.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    await orch.reapExpiredLeases();
    await makeDue(orch.queue);
    await orch.drain();

    const before = {
      task: await prisma.task.findUniqueOrThrow({ where: { id: task.id } }),
      project: await prisma.project.findUniqueOrThrow({ where: { id: project.id } }),
      jobs: await prisma.job.findMany({ where: { queue: orch.queue }, orderBy: { id: 'asc' } }),
      tasks: await prisma.task.count({ where: { projectId: project.id } }),
      costs: await prisma.costRecord.count({ where: { taskId: task.id } }),
    };
    expect(before.task.status).toBe('succeeded');

    // The first worker wakes up and reports a (different) valid result.
    const late = await orch.execute(started);
    await orch.completeRun(first!, started, late);

    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toEqual(before.task);
    expect(await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).toEqual(before.project);
    expect(await prisma.job.findMany({ where: { queue: orch.queue }, orderBy: { id: 'asc' } })).toEqual(before.jobs);
    expect(await prisma.task.count({ where: { projectId: project.id } })).toBe(before.tasks);
    expect(await prisma.costRecord.count({ where: { taskId: task.id } })).toBe(before.costs + 1);
  });

  it('requeues the task on worker shutdown, refunding the job attempt while the task attempt number keeps counting', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'timeout' }) });
    const { orch, task } = await setup({}, orchestrator(transport));
    const [job] = await orch.claim(1);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 100);
    await orch.process(job!, controller.signal);
    expect(await prisma.job.findUniqueOrThrow({ where: { id: job!.id } })).toMatchObject({ status: 'queued', attempts: 0 });
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'queued', attempts: 1 });
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).status).toBe('cancelled');
  });
});

describe('heartbeat', () => {
  it('keeps running through one failed heartbeat', async () => {
    const { orch, task } = await setup({}, orchestrator(new FakeTransport({ delayMs: 150 }), { heartbeatMs: 20 }));
    const [job] = await orch.claim(1);
    let calls = 0;
    const real = orch.heartbeat.bind(orch);
    orch.heartbeat = async (j) => (++calls === 1 ? Promise.reject(new Error('db blip')) : real(j));
    expect(await orch.process(job!)).toBe('succeeded');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('succeeded');
  });

  it('stops the run after two failed heartbeats in a row', async () => {
    const { orch, task } = await setup({}, orchestrator(new FakeTransport({ delayMs: 5_000 }), { heartbeatMs: 20 }));
    const [job] = await orch.claim(1);
    orch.heartbeat = async () => Promise.reject(new Error('db down'));
    expect(await orch.process(job!)).toBe('requeued');
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).status).toBe('cancelled');
  });

  it('stops the run at once when the lease is lost', async () => {
    const { orch, task } = await setup({}, orchestrator(new FakeTransport({ delayMs: 5_000 }), { heartbeatMs: 20 }));
    const [job] = await orch.claim(1);
    orch.heartbeat = async () => 'lost';
    const started = Date.now();
    await orch.process(job!);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).status).not.toBe('running');
  });
});

describe('budget enforcement', () => {
  it('blocks a run before any model call when today’s spend reached the limit, and suspends the agent', async () => {
    const transport = new FakeTransport();
    const { orch, task, project, ceo, organizationId, userId } = await setup({ ceo: { dailyCostLimitUsd: '1.00' } }, orchestrator(transport));
    await seedSpend(prisma, { organizationId, userId, agentId: ceo.id, costUsd: '1.000000' });
    await orch.drain();

    expect(transport.requests).toHaveLength(0);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(run.status).toBe('budget_exceeded');
    expect(await prisma.agentEvent.count({ where: { runId: run.id, type: 'budget.blocked' } })).toBe(1);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'blocked', blockedReason: 'budget_exceeded' });
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: ceo.id } })).toMatchObject({
      enabled: false,
      suspendedReason: 'daily_cost_limit',
      suspendedAt: expect.any(Date),
    });
    const audits = await prisma.auditLog.findMany({ where: { organizationId, action: 'agent.suspended' } });
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({ actorUserId: null, targetType: 'agent', targetId: ceo.id });
    expect(audits[0]!.metadata).toMatchObject({ reason: 'daily_cost_limit' });
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
  });

  it('caps the transport at the remaining daily budget', async () => {
    const transport = new FakeTransport();
    const { orch, ceo, organizationId, userId } = await setup({ ceo: { dailyCostLimitUsd: '1.00' } }, orchestrator(transport));
    await seedSpend(prisma, { organizationId, userId, agentId: ceo.id, costUsd: '0.250000' });
    const [job] = await orch.claim(1);
    await orch.process(job!);
    expect(transport.requests[0]?.maxBudgetUsd).toBe('0.750000');
  });

  it('uses the default per-run cap when the agent has no daily limit', async () => {
    const transport = new FakeTransport();
    const { orch } = await setup({}, orchestrator(transport, { defaultRunBudgetUsd: '0.40' }));
    const [job] = await orch.claim(1);
    await orch.process(job!);
    expect(transport.requests[0]?.maxBudgetUsd).toBe('0.400000');
  });

  it('applies the worker default daily limit to an agent without one (pre-call)', async () => {
    const transport = new FakeTransport();
    const { orch, task, ceo, organizationId, userId } = await setup({}, orchestrator(transport, { defaultDailyLimitUsd: '5.00' }));
    await seedSpend(prisma, { organizationId, userId, agentId: ceo.id, costUsd: '5.000000' });
    await orch.drain();
    expect(transport.requests).toHaveLength(0);
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).status).toBe('budget_exceeded');
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: ceo.id } })).suspendedReason).toBe('daily_cost_limit');
  });

  it('caps the transport by the worker default daily limit when the agent has none', async () => {
    const transport = new FakeTransport();
    const { orch, ceo, organizationId, userId } = await setup({}, orchestrator(transport, { defaultDailyLimitUsd: '5.00' }));
    await seedSpend(prisma, { organizationId, userId, agentId: ceo.id, costUsd: '4.800000' });
    const [job] = await orch.claim(1);
    await orch.process(job!);
    expect(transport.requests[0]?.maxBudgetUsd).toBe('0.200000');
  });

  it('applies the worker default daily limit after the call', async () => {
    const { orch, task } = await setup({}, orchestrator(new FakeTransport(), { defaultDailyLimitUsd: '0.004' }));
    const [job] = await orch.claim(1);
    await orch.process(job!);
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).status).toBe('budget_exceeded');
  });

  it('checks the budget on a run cancelled by shutdown after a paid call, instead of requeueing it', async () => {
    // Call 1 returns invalid output using 1,550 tokens; the corrective call hangs until the worker shuts down.
    const transport = new FakeTransport({ respond: replies({ kind: 'invalid' }, { kind: 'timeout' }) });
    const { orch, task, ceo, job } = await setup({ ceo: { maxTokensPerRun: 1000 } }, orchestrator(transport));
    const [claimed] = await orch.claim(1);
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 200);
    expect(await orch.process(claimed!, controller.signal)).toBe('budget_exceeded');
    expect(transport.requests).toHaveLength(2);
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).status).toBe('budget_exceeded');
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({ status: 'blocked', blockedReason: 'budget_exceeded' });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('done');
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: ceo.id } })).suspendedReason).toBe('max_tokens_per_run');
  });

  it('suspends the agent when a late completion pushes it over its limit, without touching the task', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'fixture' }, { kind: 'fixture', costUsd: '0.020000' }) });
    const { orch, task, ceo } = await setup({ ba: null, ceo: { dailyCostLimitUsd: '0.01' } }, orchestrator(transport));
    const [first] = await orch.claim(1);
    const started = await orch.startRun(first!);
    if (started.kind !== 'started') throw new Error('expected a started run');
    await prisma.job.update({ where: { id: first!.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    await orch.reapExpiredLeases();
    await makeDue(orch.queue);
    await orch.drain();
    const before = await prisma.task.findUniqueOrThrow({ where: { id: task.id } });

    const late = await orch.execute(started);
    expect(await orch.completeRun(first!, started, late)).toBe('late');
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toEqual(before);
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: ceo.id } })).toMatchObject({ enabled: false, suspendedReason: 'daily_cost_limit' });
    expect(await prisma.agentEvent.count({ where: { runId: started.runId, type: 'budget.blocked' } })).toBe(1);
  });

  it('ends a run over its token limit as budget_exceeded, keeps the cost, rejects the output, suspends the agent', async () => {
    const { orch, task, ceo } = await setup({ ceo: { maxTokensPerRun: 1000 } });
    const [job] = await orch.claim(1);
    await orch.process(job!);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(run.status).toBe('budget_exceeded');
    expect(await prisma.costRecord.count({ where: { runId: run.id } })).toBe(1);
    expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
      status: 'blocked',
      blockedReason: 'budget_exceeded',
      output: null,
    });
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: ceo.id } })).toMatchObject({ enabled: false, suspendedReason: 'max_tokens_per_run' });
    expect(await prisma.task.count({ where: { parentTaskId: task.id } })).toBe(0);
  });

  it('ends a run that pushes the day over its cost limit as budget_exceeded', async () => {
    const transport = new FakeTransport({ respond: replies({ kind: 'fixture', costUsd: '0.020000' }) });
    const { orch, task, ceo } = await setup({ ceo: { dailyCostLimitUsd: '0.01' } }, orchestrator(transport));
    const [job] = await orch.claim(1);
    await orch.process(job!);
    expect((await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).status).toBe('budget_exceeded');
    expect((await prisma.agent.findUniqueOrThrow({ where: { id: ceo.id } })).suspendedReason).toBe('daily_cost_limit');
  });
});

describe('assignee eligibility', () => {
  for (const [label, change] of [
    ['disabled', { enabled: false }],
    ['archived', { archivedAt: new Date() }],
    ['suspended', { enabled: false, suspendedAt: new Date(), suspendedReason: 'daily_cost_limit' as const }],
  ] as const) {
    it(`blocks the task without a model call when the assignee is ${label}`, async () => {
      const transport = new FakeTransport();
      const { orch, task, ceo, project } = await setup({}, orchestrator(transport));
      await prisma.agent.update({ where: { id: ceo.id }, data: change });
      await orch.drain();
      expect(transport.requests).toHaveLength(0);
      expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({
        status: 'failed',
        failureCategory: 'policy_violation',
        retryable: false,
      });
      expect(await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).toMatchObject({
        status: 'blocked',
        blockedReason: 'agent_unavailable',
      });
      expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
    });
  }
});
