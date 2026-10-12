import { execFileSync } from 'node:child_process';
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FAKE_OUTPUTS, type FakeReply, FakeTransport, type FakeResponder, objectiveFromPrompt } from '@aico/agent-runtime';
import { createPrismaClient, type Prisma } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { FakeSandboxRunner, type FakeSandboxResponder, limitSandboxConcurrency, type SandboxRunner, type SandboxRunRequest } from '@aico/execution-sandbox';
import { describeTemplate, type GitProvider, GitProviderError, LocalGitProvider } from '@aico/git-provider';
import { createLogger } from '@aico/observability';
import { DEFAULT_QUALITY_POLICY, type EngineeringLeadTechnicalPlanOutput, type QualityPolicy, type TechnicalPlanPayload } from '@aico/shared';
import { createAgent, createCompany, createProject, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import { cancelProject, decideApproval } from './control.ts';
import { StaticGitProviderResolver } from './git-providers.ts';
import { Orchestrator } from './orchestrator.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
const logger = createLogger({ name: 'test', level: 'silent' });
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-eng-'));
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});

const tx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn);

interface SetupOptions {
  approval?: boolean;
  respond?: FakeResponder;
  sandbox?: FakeSandboxResponder;
  sandboxDelayMs?: number;
  /** Holds sandbox steps until the promise settles (or the step aborts): deterministic ordering without delays. */
  sandboxGate?: (request: SandboxRunRequest, index: number) => Promise<unknown> | undefined;
  plan?: EngineeringLeadTechnicalPlanOutput;
  gitProvider?: (provider: LocalGitProvider) => GitProvider;
  heartbeatMs?: number;
  mergeLeaseMs?: number;
  leaseRenewMs?: number;
  stepTimeoutMs?: number;
  /** Wraps the fake sandbox (e.g. in limitSandboxConcurrency). */
  wrapSandbox?: (sandbox: FakeSandboxRunner) => SandboxRunner;
  /**
   * Phase 5: the organization's quality policy. These Phase 4 tests keep the mechanical gates on and the agent reviews
   * off by default (the review loop is covered by quality.test.ts).
   */
  quality?: Partial<QualityPolicy>;
}

async function setup(options: SetupOptions = {}) {
  const root = mkdtempSync(path.join(scratch, 'run-'));
  const reposDir = path.join(root, 'repos');
  const workspaceRoot = path.join(root, 'work');
  const local = new LocalGitProvider({ reposDir });
  const sandbox = new FakeSandboxRunner({ respond: options.sandbox, delayMs: options.sandboxDelayMs ?? 0, ...(options.sandboxGate ? { gate: options.sandboxGate } : {}) });
  const respond: FakeResponder = (request, i) => {
    if (request.outputSchemaId === 'engineering_lead.technical_plan' && options.plan) return { kind: 'output', output: options.plan };
    return options.respond?.(request, i) ?? { kind: 'fixture' };
  };
  const transport = new FakeTransport({ respond });
  const store = testArtifactStore();
  const orch = new Orchestrator({
    prisma,
    transport,
    artifactStore: store,
    logger,
    queue: uniqueQueue('eng'),
    workerId: 'w1',
    heartbeatMs: options.heartbeatMs ?? 30_000,
    engineering: {
      gitProviders: new StaticGitProviderResolver(options.gitProvider ? options.gitProvider(local) : local),
      sandbox: options.wrapSandbox ? options.wrapSandbox(sandbox) : sandbox,
      workspaceRoot,
      stepTimeoutMs: options.stepTimeoutMs ?? 60_000,
      mergePollMs: 20,
      ...(options.mergeLeaseMs ? { mergeLeaseMs: options.mergeLeaseMs } : {}),
      ...(options.leaseRenewMs ? { leaseRenewMs: options.leaseRenewMs } : {}),
    },
  });
  const company = await createCompany(prisma, { org: { requirePlanApproval: options.approval ?? false } });
  const ctx = { organizationId: company.organizationId, userId: company.userId, departmentId: company.departmentId };
  await prisma.organization.update({
    where: { id: company.organizationId },
    data: { qualityPolicy: { ...DEFAULT_QUALITY_POLICY, securityReview: false, qaReview: false, ...options.quality } },
  });
  const ui = await createAgent(prisma, ctx, { role: 'UI_UX', name: 'Uma' });
  const fe = await createAgent(prisma, ctx, { role: 'FRONTEND', name: 'Fred' });
  const be = await createAgent(prisma, ctx, { role: 'BACKEND', name: 'Bea' });
  // Phase 5: QA writes the test plan every coding task depends on; SECURITY and QA tasks of the plan run.
  const sec = await createAgent(prisma, ctx, { role: 'SECURITY', name: 'Sam' });
  const qa = await createAgent(prisma, ctx, { role: 'QA', name: 'Quinn' });
  const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
  const byKey = (key: string) => prisma.task.findFirstOrThrow({ where: { projectId: project.id, delegationKey: key } });
  const bare = () => local.repositoryPath(project.id);
  const mainLog = () =>
    execFileSync('git', ['--git-dir', bare(), 'log', '--format=%H %s%n%b%x1e', 'main'], { encoding: 'utf8' })
      .split('\x1e')
      .map((e) => e.trim())
      .filter(Boolean);
  const makeDue = () => prisma.job.updateMany({ where: { queue: orch.queue, status: 'queued' }, data: { runAfter: new Date() } });
  return { ...company, ui, fe, be, sec, qa, project, orch, transport, sandbox, store, local, workspaceRoot, byKey, mainLog, makeDue };
}

const projectStatus = (id: string) => prisma.project.findUniqueOrThrow({ where: { id } }).then((p) => p.status);

/** `<handoff>` JSON of a prompt. */
function handoffInputs(prompt: string): { artifacts?: { kind: string; ids: string[] }[]; repositoryFiles?: string[]; projectTemplate?: unknown } {
  const match = /<handoff>\n([\s\S]*?)\n<\/handoff>/.exec(prompt);
  return (JSON.parse(match![1]!) as { inputs: ReturnType<typeof handoffInputs> }).inputs;
}

describe('technical-plan approval (AC-4, AC-5, REQ-9, REQ-10; Phase 5 AC-7)', () => {
  it('holds every engineering task and the QA test plan behind one technical_plan approval', async () => {
    const s = await setup({ approval: true });
    await s.orch.drain();
    const plan = await prisma.approval.findFirstOrThrow({ where: { subjectId: s.project.id, kind: 'project_plan' } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: plan.id, userId: s.userId, decision: 'approve', queue: s.orch.queue }));
    await s.orch.drain();
    const rows = await Promise.all(['qa-test-plan', 'design-ui', 'api', 'web', 'security-review', 'qa'].map(s.byKey));
    expect(rows.map((t) => [t.delegationKey, t.status, t.blockedReason, t.assigneeAgentId])).toEqual([
      ['qa-test-plan', 'awaiting_approval', null, s.qa.id],
      ['design-ui', 'awaiting_approval', null, s.ui.id],
      ['api', 'awaiting_approval', null, s.be.id],
      ['web', 'awaiting_approval', null, s.fe.id],
      ['security-review', 'awaiting_approval', null, s.sec.id],
      ['qa', 'awaiting_approval', null, s.qa.id],
    ]);
    // REQ-10: the orchestrator's test plan task (QA, qa.test_plan, no estimate, no trace ids, child of the Eng Lead).
    const elTask = await prisma.task.findFirstOrThrow({ where: { projectId: s.project.id, assigneeRole: 'ENGINEERING_LEAD' } });
    expect(rows[0]).toMatchObject({ title: 'Plan the tests', outputSchemaId: 'qa.test_plan', estimate: null, traceIds: [], createdByAgentId: null, parentTaskId: elTask.id });
    // Every coding task depends on it; the UI/UX task does not.
    const deps = await prisma.taskDependency.findMany({ where: { dependsOnTaskId: rows[0]!.id }, select: { taskId: true } });
    expect(deps.map((d) => d.taskId).sort()).toEqual([rows[2]!.id, rows[3]!.id, rows[4]!.id, rows[5]!.id].sort());
    expect(rows.slice(2).map((t) => t.outputSchemaId)).toEqual(['engineer.code_change', 'engineer.code_change', 'engineer.code_change', 'engineer.code_change']);
    const technical = await prisma.approval.findFirstOrThrow({ where: { subjectId: s.project.id, kind: 'technical_plan' } });
    expect(technical.status).toBe('pending');
    const payload = technical.payload as unknown as TechnicalPlanPayload;
    const elArtifact = await prisma.artifact.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'technical_plan' } });
    expect(payload.technicalPlanArtifactId).toBe(elArtifact.id);
    expect(payload.engineeringLead).toEqual({ id: s.el!.id, name: 'ENGINEERING_LEAD' });
    expect(payload.tasks.map((t) => [t.key, t.role, t.runnable, t.agentName])).toEqual([
      ['qa-test-plan', 'QA', true, 'Quinn'],
      ['design-ui', 'UI_UX', true, 'Uma'],
      ['api', 'BACKEND', true, 'Bea'],
      ['web', 'FRONTEND', true, 'Fred'],
      ['security-review', 'SECURITY', true, 'Sam'],
      ['qa', 'QA', true, 'Quinn'],
    ]);
    expect(payload.tasks[0]).toMatchObject({ estimate: null, traceIds: [], dependsOn: [] });
    expect(payload.tasks[3]).toMatchObject({ dependsOn: ['design-ui', 'api', 'qa-test-plan'], estimate: 'm', traceIds: ['ST-1', 'ST-2'] });
    expect(payload.tasks[1]!.dependsOn).toEqual([]);
    expect(await projectStatus(s.project.id)).toBe('active');

    // Reject: only this approval's tasks are cancelled (plan_rejected); the project completes.
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: technical.id, userId: s.userId, decision: 'reject', reason: 'Not now', queue: s.orch.queue }));
    expect((await Promise.all(['qa-test-plan', 'design-ui', 'api', 'web'].map(s.byKey))).map((t) => [t.status, t.blockedReason])).toEqual([
      ['cancelled', 'plan_rejected'],
      ['cancelled', 'plan_rejected'],
      ['cancelled', 'plan_rejected'],
      ['cancelled', 'plan_rejected'],
    ]);
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: plan.id } })).status).toBe('approved');
    expect(await projectStatus(s.project.id)).toBe('completed');
  });

  it('approving moves only the payload tasks to pending and enqueues the dependency-free ones', async () => {
    const s = await setup({ approval: true, plan: { ...FAKE_OUTPUTS['engineering_lead.technical_plan'], engineeringTasks: FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks.filter((t) => t.key === 'design-ui') } });
    await s.orch.drain();
    const plan = await prisma.approval.findFirstOrThrow({ where: { subjectId: s.project.id, kind: 'project_plan' } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: plan.id, userId: s.userId, decision: 'approve', queue: s.orch.queue }));
    await s.orch.drain();
    // An unrelated awaiting task (not in the payload) must not move.
    const stray = await prisma.task.create({
      data: { organizationId: s.organizationId, projectId: s.project.id, title: 'Stray', objective: 'o', assigneeRole: 'UI_UX', status: 'awaiting_approval' },
    });
    const technical = await prisma.approval.findFirstOrThrow({ where: { subjectId: s.project.id, kind: 'technical_plan' } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: technical.id, userId: s.userId, decision: 'approve', queue: s.orch.queue }));
    expect((await s.byKey('design-ui')).status).toBe('queued');
    expect((await prisma.task.findUniqueOrThrow({ where: { id: stray.id } })).status).toBe('awaiting_approval');
  });
});

describe('planned SECURITY and QA tasks (Phase 5, ADR 0014; formerly AC-6)', () => {
  it('runs a QA task and a frontend task that depends on it through the coding pipeline, and the project completes', async () => {
    const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    const s = await setup({
      plan: {
        ...base,
        engineeringTasks: [
          { ...base.engineeringTasks[4]!, key: 'qa', dependsOn: [] },
          { ...base.engineeringTasks[2]!, key: 'web', dependsOn: ['qa'] },
        ],
      },
    });
    await s.orch.drain();
    expect(await s.byKey('qa')).toMatchObject({ status: 'succeeded', blockedReason: null });
    expect(await s.byKey('web')).toMatchObject({ status: 'succeeded', blockedReason: null });
    // The QA change touched tests only (outside_role_scope never fired).
    const qaPr = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: (await s.byKey('qa')).id } });
    expect((qaPr.diffStats as { path: string }[]).every((d) => /\.test\./.test(d.path))).toBe(true);
    expect(await projectStatus(s.project.id)).toBe('completed');
  });

  it('names the test plan qa-test-plan-2 when the Eng Lead already used the key (AC-7)', async () => {
    const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    const s = await setup({ plan: { ...base, engineeringTasks: [{ ...base.engineeringTasks[1]!, key: 'qa-test-plan', dependsOn: [] }] } });
    await s.orch.drain();
    const plan = await s.byKey('qa-test-plan-2');
    expect(plan).toMatchObject({ outputSchemaId: 'qa.test_plan', status: 'succeeded' });
    expect(await s.byKey('qa-test-plan')).toMatchObject({ assigneeRole: 'BACKEND', status: 'succeeded' });
  });
});

describe('engineering flow on the fake transport, local provider and fake sandbox (AC-7, AC-12)', () => {
  it('designs, opens and merges both pull requests in dependency order, and completes the project', async () => {
    const s = await setup();
    await s.orch.drain();
    expect(await projectStatus(s.project.id)).toBe('completed');
    const [design, api, web] = await Promise.all(['design-ui', 'api', 'web'].map(s.byKey));
    expect([design!.status, api!.status, web!.status]).toEqual(['succeeded', 'succeeded', 'succeeded']);

    // UI/UX: a design_spec artifact; its handoff carried the backlog and the technical plan (REQ-6).
    const spec = await prisma.artifact.findFirstOrThrow({ where: { taskId: design!.id } });
    expect(spec).toMatchObject({ kind: 'design_spec', schemaId: 'ui_ux.design_spec' });
    const uiRequest = s.transport.requests.find((r) => r.outputSchemaId === 'ui_ux.design_spec')!;
    expect(handoffInputs(uiRequest.prompt).artifacts!.map((a) => a.kind)).toEqual(['backlog', 'technical_plan']);
    expect(uiRequest.prompt).toContain('Technical plan: ');
    expect(uiRequest.prompt).not.toContain('CEO plan');
    expect(uiRequest.workspace).toBeUndefined();

    // FE handoff: technical plan, design spec and the backend's code change (REQ-7); a capped file list.
    const feRequest = s.transport.requests.find((r) => r.outputSchemaId === 'engineer.code_change' && r.agentRole === 'FRONTEND')!;
    const feInputs = handoffInputs(feRequest.prompt);
    expect(feInputs.artifacts!.map((a) => a.kind)).toEqual(['technical_plan', 'design_spec', 'code_change']);
    expect(feInputs.repositoryFiles).toEqual(expect.arrayContaining(['package.json', 'api/src/app.ts']));
    // R-2: the template description, protected paths included, reaches coding runs too; not the UI/UX designer.
    expect(feInputs.projectTemplate).toEqual(describeTemplate());
    expect(feRequest.system).toContain('inputs.projectTemplate lists every protected path');
    expect(handoffInputs(uiRequest.prompt).projectTemplate).toBeUndefined();
    expect(feRequest.workspace?.dir).toMatch(new RegExp(`${s.workspaceRoot}/ws/`));

    // Phase 5 (AC-9): the web run got only the test cases of its own key.
    const cases = handoffInputs(feRequest.prompt) as { testCases?: { taskKeys: string[] }[] };
    expect(cases.testCases?.length).toBeGreaterThan(0);
    expect(cases.testCases!.every((c) => c.taskKeys.includes('web'))).toBe(true);
    const apiRequest = s.transport.requests.find((r) => r.outputSchemaId === 'engineer.code_change' && r.agentRole === 'BACKEND')!;
    expect((handoffInputs(apiRequest.prompt) as { testCases?: { taskKeys: string[] }[] }).testCases!.every((c) => c.taskKeys.includes('api'))).toBe(true);
    expect(handoffInputs(feRequest.prompt).artifacts!.some((a) => a.kind === 'test_plan')).toBe(false);
    const testPlan = await prisma.artifact.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'test_plan' } });
    expect(testPlan).toMatchObject({ schemaId: 'qa.test_plan', schemaVersion: 1 });

    const allPrs = await prisma.pullRequest.findMany({ where: { projectId: s.project.id }, orderBy: { mergedAt: 'asc' }, include: { checkRuns: { orderBy: { id: 'asc' } } } });
    expect(allPrs).toHaveLength(4);
    expect(allPrs.every((p) => p.status === 'merged')).toBe(true);
    const prs = allPrs.filter((p) => p.taskId === api!.id || p.taskId === web!.id);
    expect(prs.map((p) => [p.taskId, p.status, p.branch])).toEqual([
      [api!.id, 'merged', 'task/api-1'],
      [web!.id, 'merged', 'task/web-1'],
    ]);
    for (const pr of prs) {
      expect(pr.checkRuns.map((c) => [c.step, c.status, c.trigger])).toEqual([
        ['secrets', 'passed', 'initial'],
        ['install', 'passed', 'initial'],
        ['build', 'passed', 'initial'],
        ['lint', 'passed', 'initial'],
        ['test', 'passed', 'initial'],
        ['audit', 'passed', 'initial'],
      ]);
      expect(pr.gatePolicy).toMatchObject({ v: 1, lint: true, audit: true, securityReview: false, qaReview: false });
      expect(pr.reviewedHeadSha).toBe(pr.headSha);
      expect(pr.body).toContain('install: passed');
      expect((pr.diffStats as { path: string }[]).length).toBe(2);
      for (const check of pr.checkRuns) expect((await s.store.get(check.logKey, check.logSha256)).length).toBe(check.logSizeBytes);
    }
    // main: template, then the four squash commits with their trailers.
    const log = s.mainLog();
    expect(log).toHaveLength(5);
    expect(log.some((entry) => entry.includes(`AICO-Task: ${web!.id}`))).toBe(true);
    expect(log.some((entry) => entry.includes(`AICO-Task: ${api!.id}`))).toBe(true);
    expect(log[4]).toContain('Project template v4');
    const repo = await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } });
    expect(repo).toMatchObject({ status: 'ready', provider: 'local', mainSha: allPrs.at(-1)!.mergedSha, mergeLeaseToken: null, templateVersion: 4 });
    // Merged task branches are deleted (P7); only main remains.
    expect(execFileSync('git', ['--git-dir', s.local.repositoryPath(s.project.id), 'for-each-ref', '--format=%(refname)', 'refs/heads'], { encoding: 'utf8' }).trim()).toBe('refs/heads/main');

    // code_change artifacts carry the delivery record.
    const change = await prisma.artifact.findFirstOrThrow({ where: { taskId: api!.id } });
    const content = JSON.parse((await s.store.get(change.storageKey, change.sha256)).toString()) as { delivery: { pullRequestNumber: number; mergedSha: string } };
    expect(content.delivery).toMatchObject({ pullRequestNumber: prs[0]!.number, mergedSha: prs[0]!.mergedSha });
    // REQ-50: the quality record.
    expect((content as unknown as { quality: { rounds: number; gates: { gate: string; status: string }[] } }).quality).toMatchObject({ rounds: 0 });

    // Events of a coding run, in order; and no workspace is left behind.
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: api!.id } });
    const types = (await prisma.agentEvent.findMany({ where: { runId: run.id }, orderBy: { id: 'asc' } })).map((e) => e.type);
    expect(types).toEqual([
      'run.started',
      'workspace.prepared',
      'model.call',
      'model.result',
      'output.validated',
      'secrets.scanned',
      'commit.created',
      'pr.opened',
      'check.finished',
      'check.finished',
      'check.finished',
      'check.finished',
      'check.finished',
      'check.finished',
      'audit.finished',
      'merge.finished',
      'artifact.created',
      'run.finished',
    ]);
    expect(run).toMatchObject({ status: 'succeeded', runTimeoutSeconds: 7200, failureDetail: null, failedStep: null });
    expect(prs[0]!.checkRuns.every((c) => c.logTruncated === false)).toBe(true);
    expect(readdirSync(path.join(s.workspaceRoot, 'ws'))).toEqual([]);
    expect(readdirSync(path.join(s.workspaceRoot, 'git'))).toEqual([]);
    expect(s.sandbox.requests.map((r) => r.step)).toEqual(Array.from({ length: 4 }, () => ['install', 'build', 'lint', 'test']).flat());
    // One audit container for the repository's lockfile; later pull requests reuse the cached result (REQ-26).
    expect(s.sandbox.audits).toHaveLength(1);
    expect(s.sandbox.audits[0]!.files).toEqual(['api/package.json', 'package-lock.json', 'package.json', 'web/package.json']);
  });

  it('feeds a storyId that is not in the backlog back as a corrective call (AC-7)', async () => {
    const spec = FAKE_OUTPUTS['ui_ux.design_spec'];
    const bad = { ...spec, screens: [{ ...spec.screens[0]!, storyIds: ['ST-99'] }] };
    let uiCalls = 0;
    const s = await setup({
      respond: (request) => (request.outputSchemaId === 'ui_ux.design_spec' && uiCalls++ === 0 ? { kind: 'output', output: bad } : { kind: 'fixture' }),
    });
    await s.orch.drain();
    const ui = s.transport.requests.filter((r) => r.outputSchemaId === 'ui_ux.design_spec');
    expect(ui).toHaveLength(2);
    expect(ui[1]!.prompt).toContain('Unknown story id \\"ST-99\\"');
    expect((await s.byKey('design-ui')).status).toBe('succeeded');
  });
});

describe('corrections and failures of coding runs (AC-3, AC-11, REQ-22)', () => {
  const onlyApi = () => {
    const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    return { ...base, engineeringTasks: [{ ...base.engineeringTasks[1]!, dependsOn: [] }] };
  };

  it('a failing test gets one corrective call with the log tail, then passes and merges', async () => {
    let tests = 0;
    const s = await setup({
      plan: onlyApi(),
      sandbox: (r) => (r.step === 'test' && tests++ === 0 ? { status: 'failed', exitCode: 1, log: 'FAIL api/src/x.test.ts\nexpected 1 to be 2\n' } : { status: 'passed' }),
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    const coding = s.transport.requests.filter((r) => r.outputSchemaId === 'engineer.code_change');
    expect(coding).toHaveLength(2);
    expect(coding[1]!.prompt).toContain('expected 1 to be 2');
    const pr = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: api.id }, include: { checkRuns: { orderBy: { id: 'asc' } } } });
    expect(pr.checkRuns.map((c) => [c.step, c.status, c.trigger])).toEqual([
      ['secrets', 'passed', 'initial'],
      ['install', 'passed', 'initial'],
      ['build', 'passed', 'initial'],
      ['lint', 'passed', 'initial'],
      ['test', 'failed', 'initial'],
      ['secrets', 'passed', 'corrected'],
      ['install', 'passed', 'corrected'],
      ['build', 'passed', 'corrected'],
      ['lint', 'passed', 'corrected'],
      ['test', 'passed', 'corrected'],
      ['audit', 'passed', 'corrected'],
    ]);
    expect(pr.status).toBe('merged');
    expect(await prisma.costRecord.count({ where: { taskId: api.id } })).toBe(2);
  });

  it('checks failing twice fail the attempt as retryable tool_error and close the pull request', async () => {
    const s = await setup({ plan: onlyApi(), sandbox: (r) => (r.step === 'build' ? { status: 'failed', exitCode: 2 } : { status: 'passed' }) });
    // CEO, BA, PM, Eng Lead, then the QA test plan (Phase 5).
    for (let i = 0; i < 5; i++) {
      const [job] = await s.orch.claim(1);
      await s.orch.process(job!);
    }
    const [api] = await s.orch.claim(1);
    expect(await s.orch.process(api!)).toBe('retry');
    const task = await s.byKey('api');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id }, orderBy: { attempt: 'desc' } });
    expect(run).toMatchObject({ status: 'failed', failureCategory: 'tool_error', retryable: true, failureDetail: 'checks_failed', failedStep: 'build' });
    expect(await prisma.pullRequest.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ status: 'closed', closedReason: 'checks_failed' });
    expect(task.status).toBe('queued');
  });

  it('a protected-path change twice fails validation_error with the reasons and no pull request (AC-11)', async () => {
    const s = await setup({
      plan: onlyApi(),
      respond: (r) => (r.outputSchemaId === 'engineer.code_change' ? { kind: 'files', files: { 'package.json': '{}', 'api/src/a.test.ts': 'x' }, output: { summary: 's', approach: 'a', testsAdded: ['api/src/a.test.ts'], followUps: [] } } : { kind: 'fixture' }),
    });
    await s.orch.drain();
    const task = await s.byKey('api');
    expect(task.status).toBe('failed');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(run).toMatchObject({ failureCategory: 'validation_error', retryable: false, failureDetail: 'guardrail_rejected', failedStep: null });
    expect(run.guardrailReasons).toEqual([{ code: 'protected_path', path: 'package.json' }]);
    const coding = s.transport.requests.filter((r) => r.outputSchemaId === 'engineer.code_change');
    expect(coding).toHaveLength(2);
    expect(coding[1]!.prompt).toContain('protected file (package.json)');
    expect(await prisma.pullRequest.count({ where: { taskId: task.id } })).toBe(0);
    const events = await prisma.agentEvent.findMany({ where: { runId: run.id, type: 'diff.rejected' } });
    expect(events.map((e) => (e.payload as { second: boolean }).second)).toEqual([false, true]);
    expect(s.mainLog()).toHaveLength(1);
  });

  it('a documentation-only change needs no test file: one call, merged (R-3)', async () => {
    const s = await setup({
      plan: onlyApi(),
      respond: (r) =>
        r.outputSchemaId === 'engineer.code_change'
          ? { kind: 'files', files: { 'README.md': '# Project\n\nHow to run the briefs API.\n', 'docs/briefs.md': 'Briefs.\n' }, output: { summary: 's', approach: 'a', testsAdded: [], followUps: [] } }
          : { kind: 'fixture' },
    });
    await s.orch.drain();
    const task = await s.byKey('api');
    expect(task.acceptanceCriteria.length).toBeGreaterThan(0);
    expect(task.status).toBe('succeeded');
    expect(s.transport.requests.filter((r) => r.outputSchemaId === 'engineer.code_change')).toHaveLength(1);
    expect(await prisma.pullRequest.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ status: 'merged' });
  });

  it('a code change naming no test file gets one corrective call, checked against the real diff (R-3)', async () => {
    const s = await setup({
      plan: onlyApi(),
      respond: (r): FakeReply =>
        r.outputSchemaId === 'engineer.code_change'
          ? !r.prompt.includes('<validation_errors>')
            ? { kind: 'files', files: { 'README.md': '# Project\n', 'api/src/briefs.ts': 'export const briefs = [];\n' }, output: { summary: 's', approach: 'a', testsAdded: [], followUps: [] } }
            : { kind: 'files', files: { 'api/src/briefs.test.ts': "import { it } from 'vitest';\nit('ok', () => {});\n" }, output: { summary: 's', approach: 'a', testsAdded: ['api/src/briefs.test.ts'], followUps: [] } }
          : { kind: 'fixture' },
    });
    await s.orch.drain();
    const task = await s.byKey('api');
    const coding = s.transport.requests.filter((r) => r.outputSchemaId === 'engineer.code_change');
    expect(coding).toHaveLength(2);
    expect(coding[1]!.prompt).toContain('Name at least one test file you added or changed');
    expect(task.status).toBe('succeeded');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    const rejected = await prisma.agentEvent.findMany({ where: { runId: run.id, type: 'output.rejected' } });
    expect(rejected).toHaveLength(1);
    expect(rejected[0]!.payload).toMatchObject({ callIndex: 0, schemaId: 'engineer.code_change' });
    expect(String((rejected[0]!.payload as { issues: string[] }).issues)).toContain('Name at least one test file you added or changed');
  });

  it('a step that spent its whole limit waiting for a sandbox slot is check_infrastructure, retried, with no corrective call (CR-2)', async () => {
    const holderRunId = '00000000-0000-4000-8000-0000000000dd';
    const sandboxes: SandboxRunner[] = [];
    const s = await setup({
      plan: onlyApi(),
      stepTimeoutMs: 300,
      // The holder's step runs until it is aborted.
      sandboxGate: (request) => (request.runId === holderRunId ? new Promise(() => undefined) : undefined),
      wrapSandbox: (fake) => {
        const limited = limitSandboxConcurrency(fake, 1);
        sandboxes.push(limited);
        return limited;
      },
    });
    // Another run holds the only slot for longer than this run's step limit.
    const occupy = new AbortController();
    const held = sandboxes[0]!.run({ step: 'install', workspaceDir: s.workspaceRoot, runId: holderRunId, signal: occupy.signal, timeoutMs: 600_000 });
    await runPlanning(s);
    const [job] = await s.orch.claim(1);
    expect(await s.orch.process(job!)).toBe('retry');
    occupy.abort();
    await held;
    const task = await s.byKey('api');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(run).toMatchObject({ status: 'failed', failureCategory: 'tool_error', retryable: true, failureDetail: 'check_infrastructure', failedStep: 'install' });
    expect(s.transport.requests.filter((r) => r.outputSchemaId === 'engineer.code_change')).toHaveLength(1);
    const check = await prisma.checkRun.findFirstOrThrow({ where: { runId: run.id, step: 'install' } });
    expect(check).toMatchObject({ step: 'install', status: 'error' });
    expect(check.summary).toMatch(/No sandbox was free/);
  });

  it('a corrective call that fails before the change is checked reports its own failure, not the earlier checks (CR-6)', async () => {
    let coding = 0;
    const s = await setup({
      plan: onlyApi(),
      sandbox: (r) => (r.step === 'test' ? { status: 'failed', exitCode: 1 } : { status: 'passed' }),
      respond: (r) => (r.outputSchemaId === 'engineer.code_change' && coding++ === 1 ? { kind: 'invalid' } : { kind: 'fixture' }),
    });
    await s.orch.drain();
    const task = await s.byKey('api');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id }, orderBy: { attempt: 'asc' } });
    expect(run).toMatchObject({ failureCategory: 'validation_error', failureDetail: null, failedStep: null, guardrailReasons: [] });
    expect(await prisma.pullRequest.findFirstOrThrow({ where: { runId: run.id } })).toMatchObject({ status: 'closed', closedReason: 'run_failed' });
  });

  it('an empty diff is rejected, then corrected (AC-11)', async () => {
    let calls = 0;
    const s = await setup({ plan: onlyApi(), respond: (r) => (r.outputSchemaId === 'engineer.code_change' && calls++ === 0 ? { kind: 'files', files: {} } : { kind: 'fixture' }) });
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
  });
});

describe('pull request body on the provider once the checks are known', () => {
  const onlyApi = () => {
    const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    return { ...base, engineeringTasks: [{ ...base.engineeringTasks[1]!, dependsOn: [] }] };
  };
  /** Records body updates and merges, in order, on the local provider. */
  const recording = (log: string[], bodies: { number: number; body: string }[], options: { failUpdates?: boolean } = {}) => (local: LocalGitProvider) =>
    Object.assign(Object.create(local) as LocalGitProvider, {
      updatePullRequestBody: async (input: Parameters<GitProvider['updatePullRequestBody']>[0]) => {
        log.push(`body #${input.number}`);
        bodies.push({ number: input.number, body: input.body });
        if (options.failUpdates) throw new GitProviderError('provider_unavailable', 'GitHub failed while updating the pull request body (status 502).', true);
      },
      merge: async (input: Parameters<LocalGitProvider['merge']>[0]) => {
        log.push(`merge #${input.number}`);
        return local.merge(input);
      },
    });

  it('updates the body with the failed results before the corrective attempt, and with the final results before the merge', async () => {
    let tests = 0;
    const log: string[] = [];
    const bodies: { number: number; body: string }[] = [];
    const s = await setup({
      plan: onlyApi(),
      sandbox: (r) => (r.step === 'test' && tests++ === 0 ? { status: 'failed', exitCode: 1, log: 'FAIL\n' } : { status: 'passed' }),
      gitProvider: recording(log, bodies),
    });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    expect(log).toEqual(['body #1', 'body #1', 'merge #1']);
    expect(bodies[0]!.body).toContain('- test: failed');
    expect(bodies[1]!.body).toContain('- test: passed');
    for (const { body } of bodies) expect(body).not.toContain('not run yet');
    // The provider's body is the app's body, rendered once.
    const pr = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: api.id } });
    expect(bodies.at(-1)!.body).toBe(pr.body);
  });

  it('a body update that fails is logged and never blocks the merge', async () => {
    const log: string[] = [];
    const s = await setup({ plan: onlyApi(), gitProvider: recording(log, [], { failUpdates: true }) });
    await s.orch.drain();
    const api = await s.byKey('api');
    expect(api.status).toBe('succeeded');
    expect(log).toEqual(['body #1', 'merge #1']);
    expect(await prisma.pullRequest.findFirstOrThrow({ where: { taskId: api.id } })).toMatchObject({ status: 'merged' });
  });

  it('after a rebase, the rerun checks update the body again before the merge', async () => {
    const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    const be = base.engineeringTasks[1]!;
    const plan = { ...base, engineeringTasks: [{ ...be, key: 'one', objective: 'one', dependsOn: [] }, { ...be, key: 'two', objective: 'two', dependsOn: [] }] };
    const disjoint: FakeResponder = (request) => {
      if (request.outputSchemaId !== 'engineer.code_change') return { kind: 'fixture' };
      const tag = objectiveFromPrompt(request.prompt) === 'one' ? 'one' : 'two';
      return {
        kind: 'files',
        files: { [`api/src/${tag}.ts`]: `export const ${tag} = 1;\n`, [`api/src/${tag}.test.ts`]: "import { it } from 'vitest';\nit('ok', () => {});\n" },
        output: { summary: tag, approach: tag, testsAdded: [`api/src/${tag}.test.ts`], followUps: [] },
      };
    };
    const log: string[] = [];
    const bodies: { number: number; body: string }[] = [];
    const s = await setup({ plan, respond: disjoint, sandboxDelayMs: 150, gitProvider: recording(log, bodies) });
    // CEO, BA, PM, Eng Lead, then the QA test plan (Phase 5).
    for (let i = 0; i < 5; i++) {
      const [job] = await s.orch.claim(1);
      await s.orch.process(job!);
    }
    const jobs = await s.orch.claim(2);
    expect(jobs).toHaveLength(2);
    expect(await Promise.all(jobs.map((job) => s.orch.process(job)))).toEqual(['succeeded', 'succeeded']);
    const prs = await prisma.pullRequest.findMany({ where: { projectId: s.project.id }, include: { checkRuns: true } });
    const rebased = prs.find((p) => p.checkRuns.some((c) => c.trigger === 'rebased'))!;
    expect(rebased).toBeDefined();
    const mine = log.filter((entry) => entry.endsWith(`#${rebased.number}`));
    expect(mine).toEqual([`body #${rebased.number}`, `body #${rebased.number}`, `merge #${rebased.number}`]);
    expect(bodies.filter((b) => b.number === rebased.number).at(-1)!.body).toBe(rebased.body);
  });
});

describe('merge serialization, conflicts and crash recovery (AC-13)', () => {
  const twoBackends = () => {
    const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    const be = base.engineeringTasks[1]!;
    return { ...base, engineeringTasks: [{ ...be, key: 'one', objective: 'one', dependsOn: [] }, { ...be, key: 'two', objective: 'two', dependsOn: [] }] };
  };
  const sameLine = (): FakeResponder => (request) => {
    if (request.outputSchemaId !== 'engineer.code_change') return { kind: 'fixture' };
    const tag = objectiveFromPrompt(request.prompt) === 'one' ? 'one' : 'two';
    return {
      kind: 'files',
      files: { 'api/src/app.ts': `export const ${tag} = 1;\n`, [`api/src/${tag}.test.ts`]: "import { it } from 'vitest';\nit('ok', () => {});\n" },
      output: { summary: tag, approach: tag, testsAdded: [`api/src/${tag}.test.ts`], followUps: [] },
    };
  };

  it('two sibling pull requests touching the same line: the second conflicts, closes, and merges on its next attempt', async () => {
    const s = await setup({ plan: twoBackends(), respond: sameLine(), sandboxDelayMs: 150 });
    // Planning first (one job at a time), then both coding runs in parallel.
    // CEO, BA, PM, Eng Lead, then the QA test plan (Phase 5).
    for (let i = 0; i < 5; i++) {
      const [job] = await s.orch.claim(1);
      await s.orch.process(job!);
    }
    const jobs = await s.orch.claim(2);
    expect(jobs).toHaveLength(2);
    const outcomes = await Promise.all(jobs.map((job) => s.orch.process(job)));
    expect(outcomes.sort()).toEqual(['retry', 'succeeded']);
    const prs = await prisma.pullRequest.findMany({ where: { projectId: s.project.id }, orderBy: { createdAt: 'asc' } });
    expect(prs.map((p) => p.status).sort()).toEqual(['closed', 'merged']);
    const conflicted = prs.find((p) => p.status === 'closed')!;
    expect(conflicted.closedReason).toBe('conflict');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: conflicted.taskId } });
    expect(run).toMatchObject({ failureCategory: 'tool_error', retryable: true, failureDetail: 'merge_conflict' });
    expect(run.failureMessage).toBe('The change conflicted with work merged into main while this task ran; it reruns from the latest main.');
    expect(await prisma.agentEvent.count({ where: { runId: run.id, type: 'merge.conflict' } })).toBe(1);
    // The next attempt starts from the new main and merges.
    await s.makeDue();
    await s.orch.drain();
    const retried = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: conflicted.taskId, status: 'merged' } });
    expect(retried).toMatchObject({ attempt: 2, branch: expect.stringMatching(/-2$/) });
    expect(await projectStatus(s.project.id)).toBe('completed');
    expect(s.mainLog()).toHaveLength(3);
  });

  it('a crash right after the compare-and-swap: the retry records the merge without a second commit', async () => {
    let crashed = false;
    const s = await setup({
      plan: { ...FAKE_OUTPUTS['engineering_lead.technical_plan'], engineeringTasks: [{ ...FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[1]!, dependsOn: [] }] },
      gitProvider: (local) =>
        Object.assign(Object.create(local) as LocalGitProvider, {
          merge: async (input: Parameters<LocalGitProvider['merge']>[0]) => {
            const done = await local.merge(input);
            if (!crashed) {
              crashed = true;
              throw new Error('worker died after the update-ref');
            }
            return done;
          },
        }),
    });
    await s.orch.drain();
    const task = await s.byKey('api');
    expect(task.status).toBe('queued');
    const codingCalls = s.transport.requests.filter((r) => r.outputSchemaId === 'engineer.code_change').length;
    await s.makeDue();
    await s.orch.drain();
    expect((await s.byKey('api')).status).toBe('succeeded');
    // No new model call and no second commit: the trailer on main was found and recorded.
    expect(s.transport.requests.filter((r) => r.outputSchemaId === 'engineer.code_change')).toHaveLength(codingCalls);
    expect(s.mainLog()).toHaveLength(2);
    const pr = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: task.id } });
    expect(pr.status).toBe('merged');
    const second = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id, attempt: 2 } });
    const merge = await prisma.agentEvent.findFirstOrThrow({ where: { runId: second.id, type: 'merge.finished' } });
    expect(merge.payload).toMatchObject({ alreadyMerged: true });
  });
});

/** A promise with its resolve, for gating fakes (CR-14: no wall-clock sleeps in the lease tests). */
function deferred<T = void>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

/** Polls a database condition (never a fixed sleep). */
async function until(check: () => Promise<boolean>, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (!(await check())) {
    if (Date.now() > deadline) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 10));
  }
}

const onlyBackend = () => ({
  ...FAKE_OUTPUTS['engineering_lead.technical_plan'],
  engineeringTasks: [{ ...FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[1]!, dependsOn: [] }],
});

const runPlanning = async (s: Awaited<ReturnType<typeof setup>>) => {
  // CEO, BA, PM, Eng Lead, then the QA test plan (Phase 5).
  for (let i = 0; i < 5; i++) {
    const [job] = await s.orch.claim(1);
    await s.orch.process(job!);
  }
};

describe('merge lease fairness and loss (P2, P6)', () => {
  const backends = (n: number) => {
    const base = FAKE_OUTPUTS['engineering_lead.technical_plan'];
    const be = base.engineeringTasks[1]!;
    return { ...base, engineeringTasks: Array.from({ length: n }, (_, i) => ({ ...be, key: `be${i}`, objective: `be${i}`, dependsOn: [] })) };
  };

  it('gives the lease to the oldest waiter first', async () => {
    const allAtChecks = deferred();
    const checksMayRun = deferred();
    const s = await setup({
      plan: backends(3),
      // Every run's first step waits until all three runs reached it: the repository is ready and its lease released.
      sandboxGate: (_request, index) => {
        if (index === 2) allAtChecks.resolve();
        return checksMayRun.promise;
      },
    });
    await runPlanning(s);
    // Three runs of one project at once: above the default per-project cap of 2 (ADR 0017).
    await prisma.organization.update({ where: { id: s.project.organizationId }, data: { maxConcurrentRunsPerProject: 3 } });
    const jobs = await s.orch.claim(3);
    expect(jobs).toHaveLength(3);
    const running = jobs.map((job) => s.orch.process(job));
    await allAtChecks.promise;
    // Hold the lease ourselves, so all three runs queue for it.
    const blocker = '00000000-0000-4000-8000-0000000000aa';
    const taken = await prisma.repository.updateMany({
      where: { projectId: s.project.id, mergeLeaseToken: null },
      data: { mergeLeaseToken: blocker, mergeLeaseExpiresAt: new Date(Date.now() + 60_000) },
    });
    expect(taken.count).toBe(1);
    checksMayRun.resolve();
    await until(async () => (await prisma.pullRequest.count({ where: { projectId: s.project.id, mergeQueuedAt: { not: null } } })) === 3);
    expect(await prisma.pullRequest.count({ where: { projectId: s.project.id, status: 'merged' } })).toBe(0);
    // Choose the queue order: be2 first, then be0, then be1.
    const prs = await prisma.pullRequest.findMany({ where: { projectId: s.project.id }, include: { task: true } });
    const t0 = Date.now() - 60_000;
    const order = ['be2', 'be0', 'be1'];
    for (const pr of prs) await prisma.pullRequest.update({ where: { id: pr.id }, data: { mergeQueuedAt: new Date(t0 + order.indexOf(pr.task.delegationKey!) * 1000) } });
    await prisma.repository.update({ where: { projectId: s.project.id }, data: { mergeLeaseToken: null, mergeLeaseExpiresAt: null } });
    expect((await Promise.all(running)).sort()).toEqual(['succeeded', 'succeeded', 'succeeded']);
    const merged = await prisma.pullRequest.findMany({ where: { projectId: s.project.id, status: 'merged' }, include: { task: true }, orderBy: { mergedAt: 'asc' } });
    expect(merged.map((pr) => pr.task.delegationKey)).toEqual(order);
  });

  it('stops a merge whose lease is lost while checks rerun, closing the pull request; the retry merges', async () => {
    const bothAtChecks = deferred();
    const rerunStarted = deferred();
    let rerunHeld = false;
    const s = await setup({
      plan: backends(2),
      leaseRenewMs: 50,
      sandboxGate: (request, index) => {
        // Both runs check their first commit before either merges, so the second merge must rebase and rerun.
        if (index < 2) {
          if (index === 1) bothAtChecks.resolve();
          return bothAtChecks.promise;
        }
        // The rerun under the lease is held until the lost lease aborts it.
        if (request.priority === 'high' && !rerunHeld) {
          rerunHeld = true;
          rerunStarted.resolve();
          return new Promise(() => undefined);
        }
        return undefined;
      },
    });
    await runPlanning(s);
    const jobs = await s.orch.claim(2);
    const running = jobs.map((job) => s.orch.process(job));
    await rerunStarted.promise;
    await prisma.repository.update({ where: { projectId: s.project.id }, data: { mergeLeaseToken: '00000000-0000-4000-8000-0000000000bb', mergeLeaseExpiresAt: new Date(Date.now() + 600_000) } });
    expect((await Promise.all(running)).sort()).toEqual(['retry', 'succeeded']);
    const lost = await prisma.agentRun.findFirstOrThrow({ where: { projectId: s.project.id, status: 'failed' } });
    expect(lost).toMatchObject({ failureCategory: 'tool_error', retryable: true });
    expect(lost.failureMessage).toMatch(/merge lease was lost/);
    expect(await prisma.pullRequest.findFirstOrThrow({ where: { runId: lost.id } })).toMatchObject({ status: 'closed', closedReason: 'run_failed' });
    expect(s.mainLog()).toHaveLength(2);
    await prisma.repository.update({ where: { projectId: s.project.id }, data: { mergeLeaseToken: null, mergeLeaseExpiresAt: null } });
    await s.makeDue();
    await s.orch.drain();
    expect(await projectStatus(s.project.id)).toBe('completed');
    expect(s.mainLog()).toHaveLength(3);
  }, 60_000);
});

describe('repository provisioning: lease, cancel and provider (P5, CR-1, CR-3)', () => {
  /** A provider whose ensureRepository waits for `release` and gives up (as GitHub's fetch would) when its signal aborts. */
  const slowProvider = (started: { resolve: () => void }, release: Promise<void>) => (local: LocalGitProvider) =>
    Object.assign(Object.create(local) as LocalGitProvider, {
      ensureRepository: async (input: Parameters<GitProvider['ensureRepository']>[0]) => {
        started.resolve();
        await new Promise<void>((resolve, reject) => {
          void release.then(resolve);
          input.signal?.addEventListener('abort', () => reject(new GitProviderError('provider_unavailable', 'The run was stopped while creating the repository.', true)), {
            once: true,
          });
        });
        return local.ensureRepository(input);
      },
    });

  it('keeps renewing the lease while a slow provider creates the repository, so nobody else can take it', async () => {
    const started = deferred();
    const release = deferred();
    const s = await setup({ plan: onlyBackend(), mergeLeaseMs: 300, leaseRenewMs: 50, gitProvider: slowProvider(started, release.promise) });
    await runPlanning(s);
    const [job] = await s.orch.claim(1);
    const running = s.orch.process(job!);
    await started.promise;
    const first = await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } });
    expect(first.mergeLeaseToken).not.toBeNull();
    // Renewals carry the lease past its first expiry (a whole lease length later), and it stays ours.
    await until(async () => {
      const row = await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } });
      return row.mergeLeaseExpiresAt!.getTime() > first.mergeLeaseExpiresAt!.getTime() + 300;
    });
    const later = await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } });
    expect(later.mergeLeaseToken).toBe(first.mergeLeaseToken);
    // A second contender cannot take it.
    const count = await prisma.$executeRaw`
      UPDATE "Repository" SET "mergeLeaseToken" = gen_random_uuid(), "mergeLeaseExpiresAt" = now() + interval '1 minute'
      WHERE "projectId" = ${s.project.id}::uuid AND ("mergeLeaseToken" IS NULL OR "mergeLeaseExpiresAt" < now())`;
    expect(count).toBe(0);
    release.resolve();
    expect(await running).toBe('succeeded');
    expect(await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } })).toMatchObject({ status: 'ready', mergeLeaseToken: null });
  });

  it('a cancel while the provider works stops it and leaves the repository provisioning, not failed', async () => {
    const started = deferred();
    const s = await setup({ plan: onlyBackend(), heartbeatMs: 50, gitProvider: slowProvider(started, new Promise(() => undefined)) });
    await runPlanning(s);
    const [job] = await s.orch.claim(1);
    const running = s.orch.process(job!);
    await started.promise;
    await tx((db) => cancelProject(db, { organizationId: s.organizationId, projectId: s.project.id, userId: s.userId }));
    expect(await running).toBe('cancelled');
    expect(await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } })).toMatchObject({ status: 'provisioning', failureDetail: null, mergeLeaseToken: null });
    expect(await projectStatus(s.project.id)).toBe('cancelled');
  });

  it('losing the provisioning lease stops the provider; the run is retried and the repository stays provisioning', async () => {
    const started = deferred();
    const s = await setup({ plan: onlyBackend(), leaseRenewMs: 50, gitProvider: slowProvider(started, new Promise(() => undefined)) });
    await runPlanning(s);
    const [job] = await s.orch.claim(1);
    const running = s.orch.process(job!);
    await started.promise;
    await prisma.repository.update({ where: { projectId: s.project.id }, data: { mergeLeaseToken: '00000000-0000-4000-8000-0000000000cc', mergeLeaseExpiresAt: new Date(Date.now() + 600_000) } });
    expect(await running).toBe('retry');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { projectId: s.project.id, status: 'failed' } });
    expect(run).toMatchObject({ failureCategory: 'tool_error', retryable: true, failureDetail: null });
    expect(run.failureMessage).toMatch(/took over creating the repository/);
    expect(await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } })).toMatchObject({ status: 'provisioning', failureDetail: null });
  });

  it('refuses a ready repository created with another git provider, as a non-retryable provider_mismatch', async () => {
    const s = await setup({ plan: onlyBackend() });
    await prisma.repository.create({
      data: { organizationId: s.organizationId, projectId: s.project.id, provider: 'github', name: 'todo-app', status: 'ready', templateVersion: 1, externalUrl: 'https://github.com/o/todo-app', githubOwner: 'o' },
    });
    await s.orch.drain();
    const task = await s.byKey('api');
    expect(task.status).toBe('failed');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } });
    expect(run).toMatchObject({ failureCategory: 'tool_error', retryable: false, failureDetail: 'provider_mismatch' });
    expect(run.failureMessage).toMatch(/created with the github Git provider, but the worker now uses local/);
    expect(await prisma.pullRequest.count({ where: { taskId: task.id } })).toBe(0);
    expect(s.transport.requests.filter((r) => r.outputSchemaId === 'engineer.code_change')).toHaveLength(0);
  });
});

describe('a run abandoned by a stopped worker (QA-1)', () => {
  it('the reaper removes its workspace and git dir and kills its containers', async () => {
    const s = await setup({ plan: onlyBackend() });
    await runPlanning(s);
    const [job] = await s.orch.claim(1);
    const started = await s.orch.startRun(job!);
    if (started.kind !== 'started') throw new Error('expected a started run');
    const runId = started.runId;
    for (const sub of ['ws', 'git']) mkdirSync(path.join(s.workspaceRoot, sub, runId, 'x'), { recursive: true });
    // The worker "crashes": its lease lapses.
    await prisma.job.update({ where: { id: job!.id }, data: { leaseExpiresAt: new Date(Date.now() - 1000) } });
    expect(await s.orch.reapExpiredLeases()).toBe(1);
    expect(existsSync(path.join(s.workspaceRoot, 'ws', runId))).toBe(false);
    expect(existsSync(path.join(s.workspaceRoot, 'git', runId))).toBe(false);
    expect(s.sandbox.killed).toEqual([runId]);
  });
});

describe('cancel during a sandbox step (AC-14, REQ-24)', () => {
  it('aborts the step, closes the pull request, deletes the workspace and ends the project cancelled', async () => {
    const s = await setup({
      plan: { ...FAKE_OUTPUTS['engineering_lead.technical_plan'], engineeringTasks: [{ ...FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[1]!, dependsOn: [] }] },
      sandboxDelayMs: 30_000,
      heartbeatMs: 100,
    });
    // CEO, BA, PM, Eng Lead, then the QA test plan (Phase 5).
    for (let i = 0; i < 5; i++) {
      const [job] = await s.orch.claim(1);
      await s.orch.process(job!);
    }
    const [job] = await s.orch.claim(1);
    const running = s.orch.process(job!);
    const deadline = Date.now() + 10_000;
    while (s.sandbox.requests.length === 0 && Date.now() < deadline) await new Promise((r) => setTimeout(r, 20));
    expect(s.sandbox.requests).toHaveLength(1);
    await tx((db) => cancelProject(db, { organizationId: s.organizationId, projectId: s.project.id, userId: s.userId }));
    expect(await running).toBe('cancelled');
    const task = await s.byKey('api');
    expect(task.status).toBe('cancelled');
    expect(await prisma.pullRequest.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ status: 'closed', closedReason: 'cancelled' });
    expect(await projectStatus(s.project.id)).toBe('cancelled');
    expect(readdirSync(path.join(s.workspaceRoot, 'ws'))).toEqual([]);
    // Only the secrets record of the head (written before the sandbox); no sandbox step recorded a result.
    expect(await prisma.checkRun.count({ where: { runId: (await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).id, step: { not: 'secrets' } } })).toBe(0);
  });
});

describe('without engineering configured', () => {
  it('fails a coding run at once as a non-retryable tool_error', async () => {
    const company = await createCompany(prisma);
    const ctx = { organizationId: company.organizationId, userId: company.userId, departmentId: company.departmentId };
    await createAgent(prisma, ctx, { role: 'BACKEND' });
    // Phase 5: the test plan (QA) and the reviewer preflight (SECURITY, QA) come first.
    await createAgent(prisma, ctx, { role: 'QA' });
    await createAgent(prisma, ctx, { role: 'SECURITY' });
    const orch = new Orchestrator({
      prisma,
      transport: new FakeTransport({ respond: (r) => (r.outputSchemaId === 'engineering_lead.technical_plan' ? { kind: 'output', output: { ...FAKE_OUTPUTS['engineering_lead.technical_plan'], engineeringTasks: [{ ...FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[1]!, dependsOn: [] }] } } : { kind: 'fixture' }) }),
      artifactStore: testArtifactStore(),
      logger,
      queue: uniqueQueue('noeng'),
      workerId: 'w',
    });
    const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: orch.queue });
    await orch.drain();
    const task = await prisma.task.findFirstOrThrow({ where: { projectId: project.id, delegationKey: 'api' } });
    expect(task.status).toBe('failed');
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: task.id } })).toMatchObject({ failureCategory: 'tool_error', retryable: false });
  });
});
