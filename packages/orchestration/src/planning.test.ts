import { chmodSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FAKE_OUTPUTS, FakeTransport, type FakeResponder } from '@aico/agent-runtime';
import { type ArtifactStore, artifactStorageKey, type FilesystemArtifactStore, MAX_ARTIFACT_OBJECT_BYTES, uuidv7 } from '@aico/artifact-store';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { createLogger } from '@aico/observability';
import { describeTemplate } from '@aico/git-provider';
import { MAX_PLANNING_OUTPUT_BYTES } from '@aico/shared';
import { createCompany, createProject, planningOnly, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import { cancelProject, decideApproval } from './control.ts';
import { Orchestrator } from './orchestrator.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());
const logger = createLogger({ name: 'test', level: 'silent' });

type Role = 'BUSINESS_ANALYST' | 'PRODUCT_MANAGER' | 'ENGINEERING_LEAD' | 'CEO';

async function setup(
  options: { respond?: FakeResponder; store?: ArtifactStore; company?: Parameters<typeof createCompany>[1]; fullPlan?: boolean } = {},
) {
  const store = testArtifactStore();
  // Planning tests complete without engineers: the Eng Lead plans only SECURITY and QA work, unless `fullPlan`.
  const transport = new FakeTransport({ respond: options.fullPlan ? options.respond : planningOnly(options.respond) });
  const orch = new Orchestrator({ prisma, transport, artifactStore: options.store ?? store, logger, queue: uniqueQueue(), workerId: 'w1' });
  const company = await createCompany(prisma, options.company);
  const created = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
  const taskFor = (role: Role) => prisma.task.findFirstOrThrow({ where: { projectId: created.project.id, assigneeRole: role } });
  const objectCount = async () => {
    let n = 0;
    for await (const entry of store.list()) if (entry.key) n++;
    return n;
  };
  return { ...company, ...created, orch, transport, store, taskFor, objectCount };
}

/** Requests the transport received for one output schema. */
const requestsFor = (transport: FakeTransport, schemaId: string) => transport.requests.filter((r) => r.outputSchemaId === schemaId);

/** The `<handoff>` JSON of a prompt. */
function handoffData(prompt: string): { inputs: { artifacts?: { artifactId: string; version: number; ids: string[]; sha256: string; truncated: boolean; content: unknown }[]; dependencyOutputs?: unknown } } {
  const match = /<handoff>\n([\s\S]*?)\n<\/handoff>/.exec(prompt);
  return JSON.parse(match![1]!) as ReturnType<typeof handoffData>;
}

describe('planning chain artifacts (AC-8, AC-11)', () => {
  it('stores one verified artifact per planning task and creates the engineering tasks (no engineers: no_eligible_agent; Phase 5 adds qa-test-plan)', async () => {
    const { orch, project, store, taskFor, el, objectCount } = await setup({ fullPlan: true });
    await orch.drain();
    // Without UI/UX, frontend and backend agents those tasks are blocked no_eligible_agent, which fails the project.
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');

    const artifacts = await prisma.artifact.findMany({ where: { projectId: project.id }, orderBy: { id: 'asc' } });
    expect(artifacts.map((a) => [a.kind, a.version, a.schemaId, a.schemaVersion])).toEqual([
      ['requirements', 1, 'business_analyst.requirements', 2],
      ['backlog', 1, 'product_manager.backlog', 1],
      ['technical_plan', 1, 'engineering_lead.technical_plan', 1],
    ]);
    expect(await objectCount()).toBe(3);
    for (const artifact of artifacts) {
      expect(artifact.storageKey).toBe(artifactStorageKey({ organizationId: artifact.organizationId, projectId: project.id, artifactId: artifact.id }));
      const bytes = await store.get(artifact.storageKey, artifact.sha256);
      expect(bytes.byteLength).toBe(artifact.sizeBytes);
      const task = await prisma.task.findUniqueOrThrow({ where: { id: artifact.taskId } });
      // Task.output is kept (A-2) and equals the stored canonical JSON; the title is the task title (A-10).
      expect(JSON.parse(bytes.toString('utf8'))).toEqual(task.output);
      expect(artifact.title).toBe(task.title);
      const event = await prisma.agentEvent.findFirstOrThrow({ where: { runId: artifact.runId, type: 'artifact.created' } });
      expect(event.payload).toEqual({ artifactId: artifact.id, kind: artifact.kind, version: 1, sizeBytes: artifact.sizeBytes, sha256: artifact.sha256 });
    }

    const elTask = await taskFor('ENGINEERING_LEAD');
    const all = await prisma.task.findMany({ where: { parentTaskId: elTask.id }, orderBy: { id: 'asc' }, include: { dependencies: { include: { dependsOn: true } } } });
    const plan = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    expect(all.map((t) => [t.delegationKey, t.assigneeRole, t.status, t.blockedReason])).toEqual([
      ['qa-test-plan', 'QA', 'blocked', 'no_eligible_agent'],
      ['design-ui', 'UI_UX', 'blocked', 'no_eligible_agent'],
      ['api', 'BACKEND', 'blocked', 'no_eligible_agent'],
      ['web', 'FRONTEND', 'blocked', 'no_eligible_agent'],
      ['security-review', 'SECURITY', 'blocked', 'no_eligible_agent'],
      ['qa', 'QA', 'blocked', 'no_eligible_agent'],
    ]);
    const engineering = all.slice(1);
    for (const [i, task] of engineering.entries()) {
      const source = plan.engineeringTasks[i]!;
      expect(task).toMatchObject({
        createdByAgentId: el!.id,
        assigneeAgentId: null,
        outputSchemaId: source.role === 'UI_UX' ? 'ui_ux.design_spec' : 'engineer.code_change',
        traceIds: source.traceIds,
        estimate: source.estimate,
        objective: source.objective,
        acceptanceCriteria: source.acceptanceCriteria,
        finishedAt: expect.any(Date),
      });
      // Phase 5: every coding task also depends on the test plan (REQ-10).
      expect(task.dependencies.map((d) => d.dependsOn.delegationKey).sort()).toEqual([...source.dependsOn, ...(source.role === 'UI_UX' ? [] : ['qa-test-plan'])].sort());
    }
    expect(await prisma.approval.count({ where: { subjectId: project.id } })).toBe(0);
  });

  it('creates no technical_plan approval when no engineering task can run (A-2)', async () => {
    const { orch, project, organizationId, userId } = await setup({ company: { org: { requirePlanApproval: true } } });
    await orch.drain();
    const approval = await prisma.approval.findFirstOrThrow({ where: { subjectId: project.id } });
    await prisma.$transaction((tx) => decideApproval(tx, { organizationId, approvalId: approval.id, userId, decision: 'approve', queue: orch.queue }));
    await orch.drain();
    expect(await prisma.approval.count({ where: { subjectId: project.id } })).toBe(1);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('completed');
  });
});

describe('input artifacts (AC-5, AC-6)', () => {
  it('passes upstream artifacts as inert data with their id index, never storage keys, org ids or raw outputs', async () => {
    const { orch, transport, organizationId, taskFor } = await setup();
    await orch.drain();
    const requirements = await prisma.artifact.findFirstOrThrow({ where: { taskId: (await taskFor('BUSINESS_ANALYST')).id } });
    const backlog = await prisma.artifact.findFirstOrThrow({ where: { taskId: (await taskFor('PRODUCT_MANAGER')).id } });

    const [pmRequest] = requestsFor(transport, 'product_manager.backlog');
    const pm = handoffData(pmRequest!.prompt);
    expect(pm.inputs.artifacts).toEqual([
      {
        artifactId: requirements.id,
        kind: 'requirements',
        version: 1,
        title: requirements.title,
        sha256: requirements.sha256,
        ids: ['US-1', 'US-2', 'FR-1', 'FR-2', 'NFR-1'],
        truncated: false,
        content: FAKE_OUTPUTS['business_analyst.requirements'],
      },
    ]);
    // Serialized once (P1): no doubly escaped quotes.
    expect(pmRequest!.prompt).not.toContain('\\"userStories\\"');
    expect(pmRequest!.prompt).toContain('"userStories":[');
    expect(pm.inputs.dependencyOutputs).toBeUndefined();
    expect(pmRequest!.prompt).not.toContain(requirements.storageKey);
    expect(pmRequest!.prompt).not.toContain('storageKey');
    expect(pmRequest!.prompt).not.toContain(organizationId);
    expect((await taskFor('PRODUCT_MANAGER')).artifactInputIds).toEqual([requirements.id]);

    const [elRequest] = requestsFor(transport, 'engineering_lead.technical_plan');
    expect(handoffData(elRequest!.prompt).inputs.artifacts!.map((a) => a.artifactId)).toEqual([requirements.id, backlog.id]);
    expect((await taskFor('ENGINEERING_LEAD')).artifactInputIds).toEqual([requirements.id, backlog.id]);
  });

  it('tells the Engineering Lead what the project template provides and protects, so it plans no scaffolding (R-2)', async () => {
    const { orch, transport } = await setup();
    await orch.drain();
    const [elRequest] = requestsFor(transport, 'engineering_lead.technical_plan');
    const inputs = handoffData(elRequest!.prompt).inputs as { projectTemplate?: unknown };
    expect(inputs.projectTemplate).toEqual(describeTemplate());
    expect(elRequest!.system).toMatch(/inputs\.projectTemplate.*never plan tasks that scaffold/i);
    // Only the Eng Lead (and coding runs) get it: planning roles upstream do not need it.
    const pmInputs = handoffData(requestsFor(transport, 'product_manager.backlog')[0]!.prompt).inputs as { projectTemplate?: unknown };
    expect(pmInputs.projectTemplate).toBeUndefined();
  });

  it('truncates a requirements artifact over 48 KB with a marker but keeps every id checkable (AC-6, edge 8)', async () => {
    const base = FAKE_OUTPUTS['business_analyst.requirements'];
    const large = {
      ...base,
      userStories: Array.from({ length: 30 }, (_, i) => ({ ...base.userStories[0]!, id: `US-${i + 1}`, iWant: 'w'.repeat(1900), soThat: 's'.repeat(1900) })),
    };
    const respond: FakeResponder = (req) => (req.outputSchemaId === 'business_analyst.requirements' ? { kind: 'output', output: large } : { kind: 'fixture' });
    const { orch, transport, project } = await setup({ respond });
    await orch.drain();
    const [input] = handoffData(requestsFor(transport, 'product_manager.backlog')[0]!.prompt).inputs.artifacts!;
    expect(input!.truncated).toBe(true);
    expect(String(input!.content)).toMatch(/…\[truncated: \d+ of \d+ bytes, sha256 [0-9a-f]{64}\]$/);
    expect(input!.ids).toHaveLength(30 + 2 + 1);
    // The PM's references were checked against the full index: the fixture cites FR-1, FR-2 and NFR-1.
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('completed');
  });

  it('gives the downstream task the latest version of an upstream artifact (seeded v2, C-5)', async () => {
    const { orch, transport, store, taskFor, organizationId, project, ba } = await setup();
    await orch.drain(2); // CEO, then BA
    const baTask = await taskFor('BUSINESS_ANALYST');
    const v1 = await prisma.artifact.findFirstOrThrow({ where: { taskId: baTask.id } });
    const content = { ...FAKE_OUTPUTS['business_analyst.requirements'], summary: 'Revised requirements.' };
    const id = uuidv7();
    const storageKey = artifactStorageKey({ organizationId, projectId: project.id, artifactId: id });
    const { sha256, size } = await store.put(storageKey, Buffer.from(JSON.stringify(content)));
    await prisma.artifact.create({
      data: { ...v1, id, version: 2, storageKey, sha256, sizeBytes: size, createdByAgentId: ba!.id, createdAt: new Date() },
    });
    await orch.drain();
    const [input] = handoffData(requestsFor(transport, 'product_manager.backlog')[0]!.prompt).inputs.artifacts!;
    expect(input).toMatchObject({ artifactId: id, version: 2 });
    expect(input!.content).toMatchObject({ summary: 'Revised requirements.' });
    expect((await taskFor('PRODUCT_MANAGER')).artifactInputIds).toEqual([id]);
  });
});

describe('cross-artifact references (AC-7, REQ-14)', () => {
  const backlog = FAKE_OUTPUTS['product_manager.backlog'];
  const fabricated = {
    ...backlog,
    epics: [{ ...backlog.epics[0]!, stories: [{ ...backlog.epics[0]!.stories[0]!, requirementIds: ['FR-99'] }] }],
    releasePlan: [],
  };

  it('rejects a PM output citing an unknown id, then accepts the corrected one with both calls recorded', async () => {
    let pmCalls = 0;
    const respond: FakeResponder = (req) =>
      req.outputSchemaId === 'product_manager.backlog' && pmCalls++ === 0 ? { kind: 'output', output: fabricated } : { kind: 'fixture' };
    const { orch, transport, taskFor, project } = await setup({ respond });
    await orch.drain();
    const pmRequests = requestsFor(transport, 'product_manager.backlog');
    expect(pmRequests).toHaveLength(2);
    expect(pmRequests[1]!.prompt).toContain('Unknown requirement id \\"FR-99\\"');
    const pmTask = await taskFor('PRODUCT_MANAGER');
    expect(pmTask.status).toBe('succeeded');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: pmTask.id } });
    expect(await prisma.costRecord.count({ where: { runId: run.id } })).toBe(2);
    expect(await prisma.agentEvent.count({ where: { runId: run.id, type: 'output.rejected' } })).toBe(1);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('completed');
  });

  it('fails the PM task with validation_error and stores no artifact when both calls cite it', async () => {
    const respond: FakeResponder = (req) => (req.outputSchemaId === 'product_manager.backlog' ? { kind: 'output', output: fabricated } : { kind: 'fixture' });
    const { orch, taskFor, objectCount } = await setup({ respond });
    await orch.drain();
    const pmTask = await taskFor('PRODUCT_MANAGER');
    expect(pmTask.status).toBe('failed');
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: pmTask.id } })).toMatchObject({ failureCategory: 'validation_error', retryable: false });
    expect(await prisma.artifact.count({ where: { taskId: pmTask.id } })).toBe(0);
    expect(await objectCount()).toBe(1); // the requirements only
  });

  it('re-checks a "succeeded" result before accepting it (defence in depth)', async () => {
    const { orch, taskFor } = await setup();
    await orch.drain(2);
    const [job] = await orch.claim(1);
    const started = await orch.startRun(job!);
    if (started.kind !== 'started') throw new Error(started.kind);
    expect(started.role).toBe('PRODUCT_MANAGER');
    const honest = await orch.execute(started);
    expect(honest.result.status).toBe('succeeded');
    expect(await orch.completeRun(job!, started, { ...honest, result: { ...honest.result, output: fabricated } })).toBe('failed');
    const pmTask = await taskFor('PRODUCT_MANAGER');
    expect(pmTask).toMatchObject({ status: 'failed', output: null });
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: pmTask.id } })).toMatchObject({ failureCategory: 'validation_error', retryable: false });
    expect(await prisma.artifact.count({ where: { taskId: pmTask.id } })).toBe(0);
  });
});

describe('explicit completion inputs (CR-1)', () => {
  it('fails a PM completion loudly when it is given no reference context, even for a valid output', async () => {
    const { orch, taskFor } = await setup();
    await orch.drain(2);
    const [job] = await orch.claim(1);
    const started = await orch.startRun(job!);
    if (started.kind !== 'started') throw new Error(started.kind);
    const executed = await orch.execute(started);
    expect(executed.acceptanceContext.referenceIds).toEqual(['US-1', 'US-2', 'FR-1', 'FR-2', 'NFR-1']);
    expect(executed.preflightBudget).toBeNull();
    expect(await orch.completeRun(job!, started, { ...executed, acceptanceContext: {} })).toBe('failed');
    const pmTask = await taskFor('PRODUCT_MANAGER');
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: pmTask.id } })).toMatchObject({ failureCategory: 'validation_error', retryable: false });
    expect(await prisma.artifact.count({ where: { taskId: pmTask.id } })).toBe(0);
  });
});

describe('planning run deadline', () => {
  it('gives PM and Eng Lead runs the longer planning deadline and every other role the default', async () => {
    const store = testArtifactStore();
    const orch = new Orchestrator({ prisma, transport: new FakeTransport(), artifactStore: store, logger, queue: uniqueQueue(), workerId: 'w', runTimeoutMs: 300_000, planningRunTimeoutMs: 900_000 });
    expect(['CEO', 'BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'ENGINEERING_LEAD'].map((role) => orch.runTimeoutMsFor(role as Role))).toEqual([300_000, 300_000, 900_000, 900_000]);
    const company = await createCompany(prisma);
    await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
    await orch.drain(2);
    const [job] = await orch.claim(1);
    const started = await orch.startRun(job!);
    if (started.kind !== 'started') throw new Error(started.kind);
    expect(started.role).toBe('PRODUCT_MANAGER');
    expect(started.handoff.limits.timeoutSeconds).toBe(900);
    expect(new Orchestrator({ prisma, transport: new FakeTransport(), artifactStore: store, logger, queue: 'q', workerId: 'w' }).runTimeoutMsFor('ENGINEERING_LEAD')).toBe(900_000);
  });

  it('keeps the store read cap equal to the planning output cap (CR-6)', () => {
    expect(MAX_ARTIFACT_OBJECT_BYTES).toBe(MAX_PLANNING_OUTPUT_BYTES);
  });
});

describe('write ordering and orphans (AC-9)', () => {
  it('writes no row when the project was cancelled during the run, leaving only an orphan object', async () => {
    const { orch, taskFor, organizationId, project, userId, objectCount } = await setup();
    await orch.drain(2);
    const [job] = await orch.claim(1);
    const started = await orch.startRun(job!);
    if (started.kind !== 'started') throw new Error(started.kind);
    const result = await orch.execute(started);
    await prisma.$transaction((tx) => cancelProject(tx, { organizationId, projectId: project.id, userId }));
    expect(await orch.completeRun(job!, started, result)).toBe('cancelled');
    expect(await prisma.artifact.count({ where: { taskId: (await taskFor('PRODUCT_MANAGER')).id } })).toBe(0);
    expect(await objectCount()).toBe(2); // requirements + the orphan backlog object
  });

  it('writes no row for a late completion after the lease was lost', async () => {
    const { orch, taskFor, objectCount } = await setup();
    await orch.drain(2);
    const [job] = await orch.claim(1);
    const started = await orch.startRun(job!);
    if (started.kind !== 'started') throw new Error(started.kind);
    const result = await orch.execute(started);
    await prisma.job.update({ where: { id: job!.id }, data: { leaseToken: uuidv7() } });
    expect(await orch.completeRun(job!, started, result)).toBe('late');
    expect(await prisma.artifact.count({ where: { taskId: (await taskFor('PRODUCT_MANAGER')).id } })).toBe(0);
    expect(await objectCount()).toBe(2);
  });

  it('writes no row when the run goes over budget after the call', async () => {
    // The PM prompt is estimated well under 2000 tokens, but the fake call uses 3700.
    const { orch, taskFor, objectCount } = await setup({ company: { pm: { maxTokensPerRun: 2000 } } });
    await orch.drain();
    const pmTask = await taskFor('PRODUCT_MANAGER');
    expect(pmTask).toMatchObject({ status: 'blocked', blockedReason: 'budget_exceeded' });
    expect(await prisma.artifact.count({ where: { taskId: pmTask.id } })).toBe(0);
    expect(await objectCount()).toBe(2);
    // CR-2: the after-call check is labelled post.
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: pmTask.id } });
    expect((await prisma.agentEvent.findFirstOrThrow({ where: { runId: run.id, type: 'budget.blocked' } })).payload).toMatchObject({
      phase: 'post',
      reason: 'max_tokens_per_run',
    });
  });
});

describe('storage failures (AC-10)', () => {
  async function tamperedChain(damage: (file: string) => void) {
    const ctx = await setup();
    await ctx.orch.drain(2);
    const requirements = await prisma.artifact.findFirstOrThrow({ where: { taskId: (await ctx.taskFor('BUSINESS_ANALYST')).id } });
    damage(path.join((ctx.store as FilesystemArtifactStore).root, requirements.storageKey));
    await ctx.orch.drain();
    return { ...ctx, requirements };
  }

  for (const [label, damage] of [
    ['tampered', (file: string) => (chmodSync(file, 0o600), writeFileSync(file, '{"summary":"tampered"}'))],
    ['missing', (file: string) => unlinkSync(file)],
  ] as const) {
    it(`fails the downstream run storage_error without a model call when its input is ${label}`, async () => {
      const { transport, taskFor, project } = await tamperedChain(damage);
      const pmTask = await taskFor('PRODUCT_MANAGER');
      expect(pmTask.status).toBe('failed');
      const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: pmTask.id } });
      expect(run).toMatchObject({ status: 'failed', failureCategory: 'storage_error', retryable: false });
      expect(requestsFor(transport, 'product_manager.backlog')).toHaveLength(0);
      expect(await prisma.costRecord.count({ where: { runId: run.id } })).toBe(0);
      expect((await prisma.job.findUniqueOrThrow({ where: { idempotencyKey: `task:${pmTask.id}` } })).status).toBe('dead');
      expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('failed');
    });
  }

  it('fails a run whose artifact cannot be stored as retryable storage_error, recording its cost, then retries', async () => {
    const real = testArtifactStore();
    let puts = 0;
    const flaky: ArtifactStore = {
      get: (key, sha) => real.get(key, sha),
      exists: (key) => real.exists(key),
      put: async (key, bytes) => {
        if (puts++ === 0) throw new Error('disk full');
        return real.put(key, bytes);
      },
    };
    const { orch, taskFor, project } = await setup({ store: flaky });
    await orch.drain(2);
    const baTask = await taskFor('BUSINESS_ANALYST');
    expect(baTask.status).toBe('queued');
    const [first] = await prisma.agentRun.findMany({ where: { taskId: baTask.id } });
    expect(first).toMatchObject({ status: 'failed', failureCategory: 'storage_error', retryable: true });
    expect(await prisma.costRecord.count({ where: { runId: first!.id } })).toBe(1);
    await prisma.job.updateMany({ where: { queue: orch.queue, status: 'queued' }, data: { runAfter: new Date(Date.now() - 1000) } });
    await orch.drain();
    expect((await taskFor('BUSINESS_ANALYST')).status).toBe('succeeded');
    expect(await prisma.artifact.count({ where: { taskId: baTask.id } })).toBe(1);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('completed');
  });
});

describe('pre-call prompt size check (P1)', () => {
  it('ends a run whose prompt alone exceeds maxTokensPerRun with no model call and suspends the agent', async () => {
    const base = FAKE_OUTPUTS['business_analyst.requirements'];
    const large = {
      ...base,
      userStories: Array.from({ length: 30 }, (_, i) => ({ ...base.userStories[0]!, id: `US-${i + 1}`, iWant: 'w'.repeat(1700), soThat: 's'.repeat(1700) })),
    };
    expect(Buffer.byteLength(JSON.stringify(large))).toBeGreaterThan(100_000);
    const respond: FakeResponder = (req) => (req.outputSchemaId === 'business_analyst.requirements' ? { kind: 'output', output: large } : { kind: 'fixture' });
    const { orch, transport, taskFor, pm } = await setup({ respond, company: { pm: { maxTokensPerRun: 10_000 } } });
    await orch.drain();
    expect(requestsFor(transport, 'product_manager.backlog')).toHaveLength(0);
    const pmTask = await taskFor('PRODUCT_MANAGER');
    expect(pmTask).toMatchObject({ status: 'blocked', blockedReason: 'budget_exceeded' });
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: pmTask.id } });
    expect(run).toMatchObject({ status: 'budget_exceeded', retryable: false });
    expect(run.failureMessage).toMatch(/no model call was made/);
    expect(await prisma.costRecord.count({ where: { runId: run.id } })).toBe(0);
    const blocked = await prisma.agentEvent.findFirstOrThrow({ where: { runId: run.id, type: 'budget.blocked' } });
    expect(blocked.payload).toMatchObject({ phase: 'pre', scope: 'agent', reason: 'max_tokens_per_run', maxTokensPerRun: 10_000 });
    expect((blocked.payload as { estimatedTokens: number }).estimatedTokens).toBeGreaterThan(10_000);
    expect(await prisma.agent.findUniqueOrThrow({ where: { id: pm!.id } })).toMatchObject({ enabled: false, suspendedReason: 'max_tokens_per_run' });
    expect(await prisma.artifact.count({ where: { taskId: pmTask.id } })).toBe(0);
  });
});
