import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FAKE_OUTPUTS, FakeTransport, type FakeResponder, type FakeScenario } from '@aico/agent-runtime';
import { createPrismaClient, ensureEnvironmentRow, type Prisma } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { deployScriptsDir, FakeDeploymentRunner, type FakeDeploymentOptions, FakeSandboxRunner, type FakeSandboxResponder } from '@aico/execution-sandbox';
import { LocalGitProvider } from '@aico/git-provider';
import { createLogger } from '@aico/observability';
import { DEFAULT_QUALITY_POLICY, DEFAULT_RELEASE_POLICY, type EngineeringLeadTechnicalPlanOutput, productionReleasePayloadSchema, type ReleasePolicy, type TechnicalPlanPayload } from '@aico/shared';
import { createAgent, createCompany, createProject, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import { cancelDeployment, cancelProject, createReleaseTask, decideApproval, onReleasePolicyChanged, requestDeployment, retryTask } from './control.ts';
import { makeWaitingProductionJobsDue } from './delivery-rules.ts';
import { DeploymentLane, HealthMonitor, reconcileEnvironments } from './deployments/lane.ts';
import { DeploymentOperations, type DeploymentRuntimeOptions, SimulatedCrash } from './deployments/operations.ts';
import { Orchestrator } from './orchestrator.ts';

/**
 * Phase 6 release pipeline on fake infrastructure (TS-3, TS-5, TS-6, TS-9, TS-13–TS-19, TS-22): the fake transport, the
 * local git provider, the fake sandbox and the fake deployment runner.
 */
const prisma = createPrismaClient(TEST_DATABASE_URL);
const logger = createLogger({ name: 'release-test', level: 'silent' });
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-eng-'));
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});
const BASE_IMAGE = `docker.io/library/node@sha256:${'e'.repeat(64)}`;
/** The private test range (the fake binds nothing; allocation picks the lowest port no environment row holds). */
const PORT_RANGE = { from: 20900, to: 20999 };

const onlyBackend = (): EngineeringLeadTechnicalPlanOutput => ({
  ...FAKE_OUTPUTS['engineering_lead.technical_plan'],
  engineeringTasks: [{ ...FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[1]!, dependsOn: [] }],
});

interface Setup {
  policy?: Partial<ReleasePolicy>;
  approval?: boolean;
  plan?: EngineeringLeadTechnicalPlanOutput;
  respond?: FakeResponder;
  sandbox?: FakeSandboxResponder;
  deploy?: FakeDeploymentOptions;
  scenario?: FakeScenario;
  runtime?: Partial<DeploymentRuntimeOptions>;
  maxRunningEnvironments?: number;
  agents?: ('UI_UX' | 'FRONTEND' | 'BACKEND' | 'SECURITY' | 'QA')[];
  releaseRunTimeoutMs?: number;
  sandboxDelayMs?: number;
}

async function setup(options: Setup = {}) {
  const root = mkdtempSync(path.join(scratch, 'rel-'));
  const local = new LocalGitProvider({ reposDir: path.join(root, 'repos') });
  const sandbox = new FakeSandboxRunner({ respond: options.sandbox, ...(options.sandboxDelayMs ? { delayMs: options.sandboxDelayMs } : {}) });
  const runner = new FakeDeploymentRunner(options.deploy);
  const store = testArtifactStore();
  const operations = new DeploymentOperations(prisma, store, logger, {
    runner,
    portRange: PORT_RANGE,
    canBind: async () => true,
    maxRunningEnvironments: options.maxRunningEnvironments ?? 1000,
    imageRetention: 3,
    drainMs: 0,
    healthTimeoutMs: 1_000,
    ...options.runtime,
  });
  const plan = options.plan ?? onlyBackend();
  const respond: FakeResponder = (request, i) => (request.outputSchemaId === 'engineering_lead.technical_plan' ? { kind: 'output', output: plan } : (options.respond?.(request, i) ?? { kind: 'fixture' }));
  const transport = new FakeTransport({ respond, scenarios: options.scenario ? { release: options.scenario } : {} });
  const queue = uniqueQueue('rel');
  const deployQueue = uniqueQueue('dep');
  const maxRunningEnvironments = options.maxRunningEnvironments ?? 1000;
  const orch = new Orchestrator({
    prisma,
    transport,
    artifactStore: store,
    logger,
    queue,
    workerId: 'w1',
    engineering: { gitProvider: local, sandbox, workspaceRoot: path.join(root, 'work'), stepTimeoutMs: 60_000, mergePollMs: 20, reviewCallTimeoutMs: 30_000, decisionReserveMs: 1_000 },
    ...(options.releaseRunTimeoutMs ? { releaseRunTimeoutMs: options.releaseRunTimeoutMs } : {}),
    release: { operations, baseImage: BASE_IMAGE, gatewayScript: path.join(deployScriptsDir(), 'gateway.mjs'), maxRunningEnvironments, deployQueue, reviewCallTimeoutMs: 30_000, reviewReserveMs: 1_000, environmentPollMs: 50 },
  });
  const company = await createCompany(prisma, { org: { requirePlanApproval: options.approval ?? false, release: { ...DEFAULT_RELEASE_POLICY, ...options.policy } } });
  const ctx = { organizationId: company.organizationId, userId: company.userId, departmentId: company.departmentId };
  // Pull request reviews are Phase 5's subject: off here, so the release flow stays short.
  await prisma.organization.update({ where: { id: company.organizationId }, data: { qualityPolicy: { ...DEFAULT_QUALITY_POLICY, securityReview: false, qaReview: false } } });
  for (const role of options.agents ?? (['UI_UX', 'FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const)) await createAgent(prisma, ctx, { role });
  const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue });
  const byKey = (key: string) => prisma.task.findFirstOrThrow({ where: { projectId: project.id, delegationKey: key } });
  const lane = new DeploymentLane({ prisma, operations, logger, queue: deployQueue, workerId: 'lane', concurrency: 1, pollIntervalMs: 20, maxRunningEnvironments });
  const makeDue = () => prisma.job.updateMany({ where: { queue, status: 'queued' }, data: { runAfter: new Date() } });
  const tags = () => execFileSync('git', ['--git-dir', local.repositoryPath(project.id), 'tag', '--list'], { encoding: 'utf8' }).split('\n').filter(Boolean).sort();
  const env = (name: 'staging' | 'production') => prisma.environment.findUnique({ where: { projectId_name: { projectId: project.id, name } } });
  return { ...company, project, orch, transport, sandbox, runner, operations, store, local, byKey, lane, makeDue, tags, env, queue, deployQueue, maxRunningEnvironments };
}

const tx = <T>(fn: (tx: Prisma.TransactionClient) => Promise<T>) => prisma.$transaction(fn);
const releases = (projectId: string) => prisma.release.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' } });

describe('release task (REQ-17, AC-6, AC-7)', () => {
  it('adds the release task after the technical plan, depending on every task and listed in the approval', async () => {
    const s = await setup({ approval: true, plan: FAKE_OUTPUTS['engineering_lead.technical_plan'] });
    await s.orch.drain();
    const projectPlan = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'project_plan' } });
    await tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId: projectPlan.id, userId: s.userId, decision: 'approve', queue: s.orch.queue }));
    await s.orch.drain();
    const release = await s.byKey('release');
    expect(release).toMatchObject({ kind: 'release', assigneeRole: 'ENGINEERING_LEAD', assigneeAgentId: s.el!.id, outputSchemaId: null, createdByAgentId: null, status: 'awaiting_approval', traceIds: [] });
    const deps = await prisma.taskDependency.findMany({ where: { taskId: release.id }, include: { dependsOn: { select: { delegationKey: true } } } });
    expect(deps.map((d) => d.dependsOn.delegationKey).sort()).toEqual(['api', 'design-ui', 'qa', 'qa-test-plan', 'security-review', 'web']);
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'technical_plan' } });
    const listed = (approval.payload as TechnicalPlanPayload).tasks.find((t) => t.key === 'release');
    expect(listed).toMatchObject({ kind: 'release', role: 'ENGINEERING_LEAD', runnable: true, estimate: null });
  });

  it('keys it release-2 on a collision, and adds none with the policy off or a UI/UX-only plan', async () => {
    const plan = onlyBackend();
    const colliding = await setup({ plan: { ...plan, engineeringTasks: [{ ...plan.engineeringTasks[0]!, key: 'release' }] } });
    await colliding.orch.drain(6);
    expect((await prisma.task.findFirstOrThrow({ where: { projectId: colliding.project.id, kind: 'release' } })).delegationKey).toBe('release-2');
    const off = await setup({ policy: { enabled: false } });
    await off.orch.drain(6);
    expect(await prisma.task.count({ where: { projectId: off.project.id, kind: 'release' } })).toBe(0);
    const design = FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks[0]!;
    const uiOnly = await setup({ plan: { ...plan, engineeringTasks: [design] } });
    await uiOnly.orch.drain(6);
    expect(await prisma.task.count({ where: { projectId: uiOnly.project.id, kind: 'release' } })).toBe(0);
  });

  it('succeeds without a release when the policy is turned off before its run (A-20)', async () => {
    const s = await setup();
    await s.orch.drain(6); // planning (4), the test plan and api: the release task is queued next.
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, enabled: false } } });
    await s.orch.drain();
    expect((await s.byKey('release')).status).toBe('succeeded');
    expect(await prisma.release.count({ where: { projectId: s.project.id } })).toBe(0);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('completed');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: (await s.byKey('release')).id } });
    expect((await prisma.agentEvent.findMany({ where: { runId: run.id } })).map((e) => e.type)).toContain('release.skipped');
  });
});

describe('a clean release end to end (AC-12, AC-21, AC-30, AC-36, REQ-130)', () => {
  it('cuts v0.1.0-rc.1, checks, packages, verifies on staging, reviews, promotes to production, tags v0.1.0 and completes', async () => {
    const s = await setup();
    await s.orch.drain();
    const project = await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } });
    expect(project.status).toBe('completed');
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ version: '0.1.0', candidate: 1, tag: 'v0.1.0-rc.1', status: 'released', finalTag: 'v0.1.0', verdict: 'passed', fixRound: 0, phase: null });
    expect(release!.imageId).toMatch(/^sha256:/);
    expect(release!.manifestKey).toMatch(/release-manifest/);
    expect(s.tags()).toEqual(['v0.1.0', 'v0.1.0-rc.1']);
    const changelog = release!.changelog as { entries: { taskKey: string }[]; totalCount: number };
    expect(changelog.entries.map((e) => e.taskKey)).toEqual(['qa-test-plan', 'api'].filter((k) => k !== 'qa-test-plan'));
    const checks = await prisma.checkRun.findMany({ where: { releaseId: release!.id }, orderBy: { createdAt: 'asc' } });
    expect(checks.map((c) => [c.step, c.status, c.trigger, c.pullRequestId])).toEqual([
      ['install', 'passed', 'release', null],
      ['build', 'passed', 'release', null],
      ['lint', 'passed', 'release', null],
      ['test', 'passed', 'release', null],
      ['audit', 'passed', 'release', null],
      ['package', 'passed', 'release', null],
      ['smoke', 'passed', 'release', null],
    ]);
    const reviews = await prisma.releaseReview.findMany({ where: { releaseId: release!.id } });
    expect(reviews.map((r) => [r.kind, r.verdict]).sort()).toEqual([
      ['qa_verification', 'passed'],
      ['security_readiness', 'passed'],
    ]);
    const releaseTask = await s.byKey('release');
    const runs = await prisma.agentRun.findMany({ where: { taskId: releaseTask.id } });
    const top = runs.filter((r) => r.parentRunId === null);
    expect(top).toHaveLength(1);
    expect(runs.filter((r) => r.parentRunId === top[0]!.id).map((r) => [r.purpose, r.round]).sort()).toEqual([
      ['release_qa_verification', 1],
      ['release_security_review', 1],
    ]);
    // The release run itself records no cost; each review call does (REQ-99).
    expect(await prisma.costRecord.count({ where: { runId: top[0]!.id } })).toBe(0);
    expect(await prisma.costRecord.count({ where: { taskId: releaseTask.id } })).toBe(2);
    const production = await s.env('production');
    const staging = await s.env('staging');
    expect(production).toMatchObject({ currentReleaseId: release!.id, status: 'running', desiredState: 'running' });
    // REQ-130: staging stops after the release (its image is kept); one slot remains.
    expect(staging).toMatchObject({ desiredState: 'stopped', status: 'stopped', currentReleaseId: release!.id });
    const deployments = await prisma.deployment.findMany({ where: { projectId: s.project.id }, orderBy: { createdAt: 'asc' }, include: { environment: { select: { name: true } } } });
    expect(deployments.map((d) => [d.environment.name, d.action, d.trigger, d.status])).toEqual([
      ['staging', 'deploy', 'release_pipeline', 'succeeded'],
      ['production', 'deploy', 'release_pipeline', 'succeeded'],
      ['staging', 'stop', 'release_pipeline', 'succeeded'],
    ]);
    expect(deployments[0]!.logKey).toMatch(/deployment-log/);
    expect(await prisma.auditLog.count({ where: { organizationId: s.organizationId, action: 'deployment.requested', actorUserId: null } })).toBe(3);
    const events = (await prisma.agentEvent.findMany({ where: { runId: top[0]!.id }, orderBy: { id: 'asc' } })).map((e) => e.type);
    for (const type of ['release.cut', 'release.checks_finished', 'release.packaged', 'deployment.started', 'deployment.switched', 'deployment.finished', 'release.verified', 'release.released']) expect(events).toContain(type);
    const reports = await prisma.releaseReport.findMany({ where: { releaseId: release!.id } });
    expect(reports.map((r) => r.stage)).toEqual(['final']);
    const report = JSON.parse((await s.store.get(reports[0]!.documentKey, reports[0]!.documentSha256, { expectedSize: reports[0]!.documentSizeBytes })).toString()) as {
      header: { status: string };
      cost: { byStage: { releaseReviews: string } };
      time: { leadTimeFromProjectSeconds: number | null };
    };
    expect(report.header.status).toBe('released');
    expect(report.cost.byStage.releaseReviews).toBe('0.020000');
    expect(report.time.leadTimeFromProjectSeconds).not.toBeNull();
    // The bare repository refuses tag pushes (its hook).
    const hook = execFileSync('cat', [path.join(s.local.repositoryPath(s.project.id), 'hooks', 'pre-receive')], { encoding: 'utf8' });
    expect(hook).toMatch(/refs\/tags/);
  });
});

async function member(organizationId: string, role: 'ADMIN' | 'VIEWER' | 'OWNER', name = role) {
  const user = await prisma.user.create({ data: { email: `${role.toLowerCase()}-${crypto.randomUUID()}@example.com`, name, passwordHash: 'x' } });
  await prisma.membership.create({ data: { organizationId, userId: user.id, role } });
  return user;
}

const decide = (s: { organizationId: string; orch: Orchestrator; deployQueue: string }, approvalId: string, userId: string, role: 'OWNER' | 'ADMIN', decision: 'approve' | 'reject', reason?: string) =>
  tx((db) => decideApproval(db, { organizationId: s.organizationId, approvalId, userId, role, decision, ...(reason ? { reason } : {}), queue: s.orch.queue, deployQueue: s.deployQueue, maxRunningEnvironments: 1000 }));

describe('production approval (REQ-65–REQ-68, AC-33, AC-34)', () => {
  it('asks under `always`, resumes without new checks after approve, and writes report versions', async () => {
    const s = await setup({ policy: { productionApproval: 'always' } });
    await s.orch.drain();
    const releaseTask = await s.byKey('release');
    expect(releaseTask.status).toBe('awaiting_approval');
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ status: 'verified', phase: 'awaiting_approval' });
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    const payload = productionReleasePayloadSchema.parse(approval.payload);
    expect(payload).toMatchObject({ askedBecause: 'always', trigger: 'release_pipeline', releaseId: release!.id, verdict: 'passed', openBlockingReleaseDefectIds: [], reportVersion: 1 });
    expect(approval.subjectType).toBe('task');
    expect((await prisma.releaseReport.findMany({ where: { releaseId: release!.id } })).map((r) => [r.version, r.stage])).toEqual([[1, 'verification']]);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: releaseTask.id, parentRunId: null }, orderBy: { createdAt: 'desc' } });
    expect(run.status).toBe('needs_input');
    const checksBefore = await prisma.checkRun.count({ where: { releaseId: release!.id } });
    // A repeat of the same decision is a no-op; the opposite one is refused.
    await decide(s, approval.id, s.userId, 'OWNER', 'approve');
    expect((await decide(s, approval.id, s.userId, 'OWNER', 'approve')).changed).toBe(false);
    await expect(decide(s, approval.id, s.userId, 'OWNER', 'reject', 'no')).rejects.toMatchObject({ code: 'APPROVAL_ALREADY_DECIDED' });
    await s.orch.drain();
    expect((await releases(s.project.id))[0]).toMatchObject({ status: 'released', finalTag: 'v0.1.0' });
    expect(await prisma.checkRun.count({ where: { releaseId: release!.id } })).toBe(checksBefore);
    expect(await prisma.releaseReview.count({ where: { releaseId: release!.id } })).toBe(2);
    expect((await prisma.releaseReport.findMany({ where: { releaseId: release!.id }, orderBy: { version: 'asc' } })).map((r) => r.stage)).toEqual(['verification', 'final']);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('completed');
  });

  it('rejects: the release is rejected, the task fails, the project fails, and a final report is written', async () => {
    const s = await setup({ policy: { productionApproval: 'always' } });
    await s.orch.drain();
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    await decide(s, approval.id, s.userId, 'OWNER', 'reject', 'Not now.');
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ status: 'rejected', failureDetail: 'release_rejected', phase: null });
    expect((await s.byKey('release')).status).toBe('failed');
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('failed');
    await s.orch.drain();
    const { writePendingFinalReports } = await import('./release/report.ts');
    await writePendingFinalReports(prisma, s.store);
    expect((await prisma.releaseReport.findMany({ where: { releaseId: release!.id } })).map((r) => r.stage)).toContain('final');
    // An admin retry starts a new cycle: the same commit gets a new candidate (the rejected one is not reusable).
    await tx((db) => retryTask(db, { organizationId: s.organizationId, taskId: release!.taskId, defaultDailyLimitUsd: null, queue: s.orch.queue }));
    await s.orch.drain();
    const after = await releases(s.project.id);
    expect(after.map((r) => [r.candidate, r.status, r.fixRound])).toEqual([
      [1, 'rejected', 0],
      [2, 'verified', 0],
    ]);
  });

  it('enforces the approver role and separation of duties, with the relaxation when the owner turns it off (AC-34)', async () => {
    const s = await setup({ policy: { productionApproval: 'risk_accepted', approverRole: 'OWNER' } });
    const adminA = await member(s.organizationId, 'ADMIN');
    await s.orch.drain(6);
    // A risk accepted by Ada on the api task's pull request is in scope (A-27): the approval is asked.
    const api = await s.byKey('api');
    const pr = await prisma.pullRequest.findFirstOrThrow({ where: { taskId: api.id } });
    const repository = await prisma.repository.findUniqueOrThrow({ where: { projectId: s.project.id } });
    await prisma.defect.create({
      data: {
        organizationId: s.organizationId,
        projectId: s.project.id,
        repositoryId: repository.id,
        taskId: api.id,
        pullRequestId: pr.id,
        runId: pr.runId,
        source: 'security_review',
        severity: 'high',
        category: 'injection',
        title: 'Accepted risk',
        description: '',
        recommendation: '',
        fingerprint: 'a'.repeat(64),
        blocking: true,
        remediable: true,
        status: 'accepted',
        resolvedAt: new Date(),
        resolvedById: adminA.id,
        resolutionReason: 'Known.',
      },
    });
    await s.orch.drain();
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    expect(productionReleasePayloadSchema.parse(approval.payload)).toMatchObject({ askedBecause: 'accepted_risk', defectsInScopeCount: 1 });
    await expect(decide(s, approval.id, adminA.id, 'ADMIN', 'approve')).rejects.toMatchObject({ code: 'APPROVER_ROLE_REQUIRED' });
    // Separation of duties on in the snapshot and the current policy: the owner who accepted it may not approve.
    await prisma.release.updateMany({ where: { projectId: s.project.id }, data: { policy: { ...DEFAULT_RELEASE_POLICY, approverRole: 'ADMIN', separationOfDuties: true, blockSeverity: 'high' } } });
    await prisma.approval.update({ where: { id: approval.id }, data: { payload: { ...(approval.payload as object), policy: { productionApproval: 'risk_accepted', approverRole: 'ADMIN', separationOfDuties: true } } } });
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, separationOfDuties: true } } });
    await expect(decide(s, approval.id, adminA.id, 'ADMIN', 'approve')).rejects.toMatchObject({ code: 'SEPARATION_OF_DUTIES', details: { reason: 'accepted_risk_in_scope' } });
    // Rejecting is not subject to separation; turning separation off in the current policy relaxes it (A-12).
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, separationOfDuties: false } } });
    expect((await decide(s, approval.id, adminA.id, 'ADMIN', 'approve')).changed).toBe(true);
  });
});

describe('verdict and fix rounds (REQ-59–REQ-64, AC-30, AC-31)', () => {
  it('turns a smoke failure into a backend fix task, then cuts rc.2 that passes and is released', async () => {
    const s = await setup({ deploy: { mode: 'smoke_fail' } });
    await s.orch.drain(7);
    s.runner.mode = 'healthy';
    const fix = await s.byKey('release-fix-1-backend');
    const releaseTask = await s.byKey('release');
    expect(fix).toMatchObject({ kind: 'work', parentTaskId: releaseTask.id, createdByAgentId: null, outputSchemaId: 'engineer.code_change', assigneeRole: 'BACKEND' });
    expect(fix.acceptanceCriteria[0]).toMatch(/Smoke test failed/);
    expect(releaseTask.status).toBe('pending');
    const [rc1] = await releases(s.project.id);
    expect(rc1).toMatchObject({ status: 'verifying', phase: 'fixing', fixRound: 1 });
    const smokeDefect = await prisma.defect.findFirstOrThrow({ where: { releaseId: rc1!.id, source: 'smoke' } });
    expect(smokeDefect).toMatchObject({ severity: 'high', blocking: true, remediable: true, status: 'open', pullRequestId: null });
    expect(smokeDefect.description).toMatch(/untrusted output/);
    // The staging pod of rc.1 was removed: staging is unchanged (it had nothing before).
    expect((await s.env('staging'))?.currentReleaseId).toBeNull();
    await s.orch.drain();
    // The fix task's prompt carried its defects and the technical plan (REQ-62).
    const fixPrompt = s.transport.requests.find((r) => r.outputSchemaId === 'engineer.code_change' && r.prompt.includes('releaseDefects'));
    expect(fixPrompt?.prompt).toContain(smokeDefect.id);
    const all = await releases(s.project.id);
    expect(all.map((r) => [r.tag, r.status, r.fixRound])).toEqual([
      ['v0.1.0-rc.1', 'superseded', 1],
      ['v0.1.0-rc.2', 'released', 1],
    ]);
    expect((await prisma.defect.findUniqueOrThrow({ where: { id: smokeDefect.id } })).status).toBe('fixed');
    expect(await prisma.releaseReview.count({ where: { releaseId: all[0]!.id } })).toBe(0);
    expect(await prisma.releaseReview.count({ where: { releaseId: all[1]!.id } })).toBe(2);
    // At most 4 review calls per candidate (REQ-64).
    const reviewRuns = await prisma.agentRun.findMany({ where: { taskId: releaseTask.id, parentRunId: { not: null } }, select: { id: true } });
    expect(await prisma.costRecord.count({ where: { runId: { in: reviewRuns.map((r) => r.id) } } })).toBeLessThanOrEqual(4);
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('completed');
  });

  it('fails verification when no fix round is left (maxFixRounds 0)', async () => {
    const s = await setup({ policy: { maxFixRounds: 0 }, deploy: { mode: 'smoke_fail' } });
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ status: 'verification_failed', verdict: 'failed', failureDetail: 'verification_failed' });
    expect((await s.byKey('release')).status).toBe('failed');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: release!.taskId, parentRunId: null }, orderBy: { createdAt: 'desc' } });
    expect(run).toMatchObject({ status: 'failed', failureDetail: 'verification_failed', retryable: false });
    // A retry starts a new cycle: fixRound 0 on the next candidate (AC-9).
    s.runner.mode = 'healthy';
    await tx((db) => retryTask(db, { organizationId: s.organizationId, taskId: release!.taskId, defaultDailyLimitUsd: null, queue: s.orch.queue }));
    await s.orch.drain();
    expect((await releases(s.project.id)).map((r) => [r.candidate, r.status, r.fixRound])).toEqual([
      [1, 'verification_failed', 0],
      [2, 'released', 0],
    ]);
  });

  it('fixes a security release finding in one round and reports it fixed on rc.2', async () => {
    const s = await setup({ scenario: 'release_fixed_round1' });
    await s.orch.drain();
    const all = await releases(s.project.id);
    expect(all.map((r) => [r.tag, r.status])).toEqual([
      ['v0.1.0-rc.1', 'superseded'],
      ['v0.1.0-rc.2', 'released'],
    ]);
    expect(await prisma.task.count({ where: { projectId: s.project.id, delegationKey: 'release-fix-1-security' } })).toBe(1);
    const defect = await prisma.defect.findFirstOrThrow({ where: { releaseId: all[0]!.id, source: 'release_security_review' } });
    expect(defect.status).toBe('fixed');
    expect(defect.releaseReviewId).not.toBeNull();
  });

  it('synthesizes a missing-verification defect for a must id left not_verified and gives it to QA', async () => {
    const s = await setup({ scenario: 'release_missing_verification' });
    await s.orch.drain(7);
    const [rc1] = await releases(s.project.id);
    const defect = await prisma.defect.findFirstOrThrow({ where: { releaseId: rc1!.id, source: 'release_qa_verification' } });
    expect(defect).toMatchObject({ category: 'missing_verification', severity: 'high', findingId: 'FR-1', title: 'FR-1 is not verified' });
    expect(await prisma.task.count({ where: { projectId: s.project.id, delegationKey: 'release-fix-1-qa' } })).toBe(1);
  });

  it('exhausted review findings verify with risk, and the approval needs a reason that accepts them', async () => {
    const s = await setup({ scenario: 'release_security_finding', policy: { maxFixRounds: 0 } });
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ status: 'verified', verdict: 'risk' });
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    const payload = productionReleasePayloadSchema.parse(approval.payload);
    expect(payload).toMatchObject({ askedBecause: 'open_release_defects', verdict: 'risk' });
    expect(payload.openBlockingReleaseDefectIds).toHaveLength(1);
    await expect(decide(s, approval.id, s.userId, 'OWNER', 'approve')).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await decide(s, approval.id, s.userId, 'OWNER', 'approve', 'Accepted for the demo.');
    expect(await prisma.defect.findUniqueOrThrow({ where: { id: payload.openBlockingReleaseDefectIds[0]! } })).toMatchObject({ status: 'accepted', resolvedById: s.userId, resolutionReason: 'Accepted for the demo.' });
    await s.orch.drain();
    expect((await releases(s.project.id))[0]?.status).toBe('released');
  });

  it('blocks the release task before any cut when a required reviewer is missing (AC-10)', async () => {
    const s = await setup({ agents: ['BACKEND', 'QA'] });
    await s.orch.drain();
    const releaseTask = await s.byKey('release');
    expect(releaseTask).toMatchObject({ status: 'blocked', blockedReason: 'agent_unavailable' });
    expect(await prisma.release.count({ where: { projectId: s.project.id } })).toBe(0);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: releaseTask.id } });
    expect(run).toMatchObject({ status: 'failed', failureDetail: 'review_unavailable' });
  });
});


describe('release failures and waits (REQ-27, REQ-33, REQ-43, REQ-69, A-5, A-11)', () => {
  it('a failing release check fails the release as build_failed without a retry', async () => {
    const state = { fail: false };
    const s = await setup({ sandbox: (request) => (state.fail && request.step === 'test' ? { status: 'failed', exitCode: 1 } : { status: 'passed' }) });
    await s.orch.drain(6);
    state.fail = true;
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ status: 'build_failed', failureDetail: 'release_build_failed', verdict: 'failed', imageId: null });
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: release!.taskId, parentRunId: null } });
    expect(run).toMatchObject({ status: 'failed', failureDetail: 'release_build_failed', retryable: false });
    expect((await s.byKey('release')).status).toBe('failed');
    expect(s.tags()).toEqual(['v0.1.0-rc.1']);
  });

  it('waits for an environment slot without spending an attempt, then reuses rc.1 (A-5)', async () => {
    const s = await setup({ maxRunningEnvironments: 0 });
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ status: 'building', phase: 'waiting_for_capacity', candidate: 1 });
    const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, payload: { path: ['taskId'], equals: release!.taskId } }, orderBy: { createdAt: 'desc' } });
    expect(job).toMatchObject({ status: 'queued', attempts: 0 });
    expect(job.runAfter.getTime()).toBeGreaterThan(Date.now() + 60_000);
    expect(await prisma.checkRun.count({ where: { releaseId: release!.id } })).toBe(0);
  });

  it('rolls production back when the post-switch check fails, then succeeds on the retry (REQ-43)', async () => {
    const state = { failPostSwitch: 1 };
    const s = await setup({
      deploy: {
        respond: (op) => {
          if (op !== 'probeEdge' || state.failPostSwitch === 0) return undefined;
          state.failPostSwitch--;
          return { ok: false, failures: [{ probe: 'health', detail: 'GET /__aico/health answered 500' }], log: '', infrastructure: false };
        },
      },
    });
    await s.orch.drain();
    const deployments = await prisma.deployment.findMany({ where: { projectId: s.project.id }, orderBy: { createdAt: 'asc' }, include: { environment: { select: { name: true } } } });
    expect(deployments.map((d) => [d.environment.name, d.action, d.status])).toEqual([
      ['staging', 'deploy', 'succeeded'],
      ['production', 'deploy', 'rolled_back'],
    ]);
    // Nothing served before: production is failed and its edge answers 503.
    expect(await s.env('production')).toMatchObject({ status: 'failed', currentReleaseId: null });
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: (await s.byKey('release')).id, parentRunId: null }, orderBy: { createdAt: 'asc' } });
    expect(run).toMatchObject({ status: 'failed', failureDetail: 'production_deploy_failed', retryable: true });
    await s.makeDue();
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ status: 'released', candidate: 1 });
    expect(await s.env('production')).toMatchObject({ status: 'running', currentReleaseId: release!.id });
    // The retry resumed at production: no second staging deploy and no new checks.
    expect(await prisma.deployment.count({ where: { projectId: s.project.id, action: 'deploy' } })).toBe(3);
  });

  it('holds production while frozen and resumes when the freeze is lifted (A-11, REQ-14)', async () => {
    const s = await setup({ policy: { freeze: { active: true, reason: 'Launch week' } } });
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ status: 'verified', phase: 'waiting_for_window' });
    expect(await s.env('production')).toBeNull();
    const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, status: 'queued' } });
    expect(job.attempts).toBe(0);
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY } } });
    expect(await tx((db) => onReleasePolicyChanged(db, { organizationId: s.organizationId, freezeOrWindowsChanged: true }))).toBe(1);
    await s.orch.drain();
    expect((await releases(s.project.id))[0]?.status).toBe('released');
  });

  it('waits for the next deploy window, and a window change makes it due', async () => {
    const hour = new Date().getUTCHours();
    const hh = (h: number) => `${String(h % 24).padStart(2, '0')}:00`;
    const s = await setup({ policy: { windows: [{ days: ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'], start: hh(hour + 2), end: hh(hour + 3) }] } });
    await s.orch.drain();
    expect((await releases(s.project.id))[0]).toMatchObject({ status: 'verified', phase: 'waiting_for_window' });
    const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, status: 'queued' } });
    expect(job.runAfter.getTime()).toBeGreaterThan(Date.now() + 30 * 60_000);
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY } } });
    expect(await tx((db) => makeWaitingProductionJobsDue(db, s.organizationId))).toBe(1);
    await s.orch.drain();
    expect((await releases(s.project.id))[0]?.status).toBe('released');
  });

  it('cancelling the project cancels the waiting release and its approval', async () => {
    const s = await setup({ policy: { productionApproval: 'always' } });
    await s.orch.drain();
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release' } });
    await tx((db) => cancelProject(db, { organizationId: s.organizationId, projectId: s.project.id, userId: s.userId }));
    await s.orch.drain();
    expect((await prisma.approval.findUniqueOrThrow({ where: { id: approval.id } })).status).toBe('cancelled');
    expect((await releases(s.project.id))[0]?.status).toBe('cancelled');
    expect((await s.byKey('release')).status).toBe('cancelled');
  });

  it('keeps only the current, previous and newest images (REQ-83, AC-42)', async () => {
    const s = await setup({ deploy: { mode: 'smoke_fail' }, runtime: { imageRetention: 0 } });
    await s.orch.drain(7);
    s.runner.mode = 'healthy';
    await s.orch.drain();
    const [rc1, rc2] = await releases(s.project.id);
    expect(rc2?.status).toBe('released');
    expect(rc1?.imageRemovedAt).not.toBeNull();
    expect(rc2?.imageRemovedAt).toBeNull();
    expect(s.runner.images.has(rc1!.imageId!)).toBe(false);
    expect(s.runner.images.has(rc2!.imageId!)).toBe(true);
  });
});

describe('createReleaseTask (REQ-18)', () => {
  it('refuses while the policy is off, when a release task exists, and before engineering is done; reopens a completed project', async () => {
    const s = await setup({ policy: { enabled: false } });
    await s.orch.drain();
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('completed');
    await expect(tx((db) => createReleaseTask(db, { organizationId: s.organizationId, projectId: s.project.id, queue: s.queue }))).rejects.toMatchObject({ code: 'RELEASE_POLICY_DISABLED' });
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY } } });
    const created = await tx((db) => createReleaseTask(db, { organizationId: s.organizationId, projectId: s.project.id, queue: s.queue }));
    expect(created.projectReopened).toBe(true);
    await expect(tx((db) => createReleaseTask(db, { organizationId: s.organizationId, projectId: s.project.id, queue: s.queue }))).rejects.toMatchObject({ code: 'RELEASE_TASK_EXISTS' });
    await s.orch.drain();
    expect((await releases(s.project.id))[0]?.status).toBe('released');
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('completed');
    const fresh = await setup({ policy: { enabled: false } });
    await prisma.organization.update({ where: { id: fresh.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY } } });
    await expect(tx((db) => createReleaseTask(db, { organizationId: fresh.organizationId, projectId: fresh.project.id, queue: fresh.queue }))).rejects.toMatchObject({ code: 'CONFLICT' });
  });
});

describe('manual deployments and the lane (REQ-72–REQ-81, REQ-125, A-41)', () => {
  const crash = { afterSwitchCommit: false };
  async function released() {
    const s = await setup({
      runtime: {
        leaseMs: 300,
        hooks: {
          afterSwitchCommit: async () => {
            if (!crash.afterSwitchCommit) return;
            crash.afterSwitchCommit = false;
            throw new SimulatedCrash();
          },
        },
      },
    });
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release?.status).toBe('released');
    const admin = await member(s.organizationId, 'ADMIN');
    const request = (target: { environmentId: string } | { projectId: string; name: 'staging' | 'production' }, action: 'deploy' | 'rollback' | 'stop' | 'start', extra: { releaseId?: string; reason?: string; role?: 'OWNER' | 'ADMIN'; max?: number } = {}) =>
      tx((db) =>
        requestDeployment(db, {
          organizationId: s.organizationId,
          userId: extra.role === 'OWNER' ? s.userId : admin.id,
          userName: 'Ada',
          role: extra.role ?? 'ADMIN',
          target,
          action,
          ...(extra.releaseId ? { releaseId: extra.releaseId } : {}),
          ...(extra.reason ? { reason: extra.reason } : {}),
          maxRunningEnvironments: extra.max ?? 1000,
          deployQueue: s.deployQueue,
        }),
      );
    return { ...s, release: release!, admin, request };
  }

  it('starts and stops staging through the lane, refusing repeats, a busy environment and full capacity', async () => {
    const s = await released();
    const staging = (await s.env('staging'))!;
    await expect(s.request({ environmentId: staging.id }, 'start', { max: 1 })).rejects.toMatchObject({ code: 'ENVIRONMENT_CAPACITY' });
    const started = await s.request({ environmentId: staging.id }, 'start');
    expect(started).toMatchObject({ status: 'queued', environmentName: 'staging', approvalId: null });
    await expect(s.request({ environmentId: staging.id }, 'stop')).rejects.toMatchObject({ code: 'DEPLOYMENT_IN_PROGRESS', details: { reason: 'in_progress' } });
    expect(await s.lane.drain()).toBe(1);
    expect(await prisma.deployment.findUniqueOrThrow({ where: { id: started.deploymentId } })).toMatchObject({ status: 'succeeded', trigger: 'manual', requestedById: s.admin.id });
    expect(await s.env('staging')).toMatchObject({ status: 'running', desiredState: 'running', currentReleaseId: s.release.id });
    await expect(s.request({ environmentId: staging.id }, 'start')).rejects.toMatchObject({ details: { reason: 'already_running' } });
    const stopped = await s.request({ projectId: s.project.id, name: 'staging' }, 'stop');
    await s.lane.drain();
    expect(await prisma.deployment.findUniqueOrThrow({ where: { id: stopped.deploymentId } })).toMatchObject({ status: 'succeeded', releaseId: null });
    expect(await s.env('staging')).toMatchObject({ status: 'stopped', desiredState: 'stopped' });
    await expect(s.request({ environmentId: staging.id }, 'stop')).rejects.toMatchObject({ details: { reason: 'already_stopped' } });
  });

  it('checks production deploys: reason, approver role, already current, no previous release', async () => {
    const s = await released();
    const production = (await s.env('production'))!;
    await expect(s.request({ environmentId: production.id }, 'deploy', { releaseId: s.release.id })).rejects.toMatchObject({ code: 'VALIDATION_FAILED' });
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, approverRole: 'OWNER' } } });
    await expect(s.request({ environmentId: production.id }, 'deploy', { releaseId: s.release.id, reason: 'Again' })).rejects.toMatchObject({ code: 'APPROVER_ROLE_REQUIRED' });
    await expect(s.request({ environmentId: production.id }, 'deploy', { releaseId: s.release.id, reason: 'Again', role: 'OWNER' })).rejects.toMatchObject({ details: { reason: 'already_current' } });
    await expect(s.request({ environmentId: production.id }, 'rollback')).rejects.toMatchObject({ code: 'RELEASE_NOT_DEPLOYABLE', details: { reason: 'no_previous_release' } });
  });

  it('holds a manual production start while frozen and cancels a waiting request; repeating the cancel is a no-op', async () => {
    const s = await released();
    const production = (await s.env('production'))!;
    const stop = await s.request({ environmentId: production.id }, 'stop');
    await s.lane.drain();
    expect((await prisma.deployment.findUniqueOrThrow({ where: { id: stop.deploymentId } })).status).toBe('succeeded');
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, freeze: { active: true, reason: 'Audit' } } } });
    const start = await s.request({ environmentId: production.id }, 'start');
    expect(start.status).toBe('waiting');
    expect(await s.lane.drain()).toBe(0);
    expect(await tx((db) => cancelDeployment(db, { organizationId: s.organizationId, deploymentId: start.deploymentId }))).toMatchObject({ changed: true });
    expect(await tx((db) => cancelDeployment(db, { organizationId: s.organizationId, deploymentId: start.deploymentId }))).toMatchObject({ changed: false });
    await expect(tx((db) => cancelDeployment(db, { organizationId: s.organizationId, deploymentId: stop.deploymentId }))).rejects.toMatchObject({ details: { reason: 'deployment_finished' } });
    await expect(tx((db) => cancelDeployment(db, { organizationId: crypto.randomUUID(), deploymentId: start.deploymentId }))).rejects.toMatchObject({ code: 'NOT_FOUND' });
  });

  it('recovers from a crash after the switch commit: the deployment fails interrupted and reconcile repairs the edge (REQ-125)', async () => {
    const s = await released();
    const staging = (await s.env('staging'))!;
    const started = await s.request({ environmentId: staging.id }, 'start');
    crash.afterSwitchCommit = true;
    await expect(s.lane.drain()).rejects.toBeInstanceOf(SimulatedCrash);
    expect((await prisma.deployment.findUniqueOrThrow({ where: { id: started.deploymentId } })).status).toBe('running');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(s.runner.environments.get(staging.id)?.upstream).toBeNull();
    await reconcileEnvironments({ prisma, operations: s.operations, logger, deployQueue: s.deployQueue });
    expect(await prisma.deployment.findUniqueOrThrow({ where: { id: started.deploymentId } })).toMatchObject({ status: 'failed', failureDetail: 'interrupted' });
    // The database committed the switch: the edge serves the new current pod after the repair.
    const env = (await s.env('staging'))!;
    const pod = `aico-${env.currentDeploymentId}`;
    expect(s.runner.environments.get(env.id)?.upstream).toBe(s.runner.pods.get(pod)?.address);
  });

  it('marks an environment unhealthy after three failed probes and healthy again after one success (REQ-82)', async () => {
    const s = await released();
    const monitor = new HealthMonitor({ prisma, operations: s.operations, logger, intervalMs: 60_000 });
    await monitor.tick();
    expect((await s.env('production'))?.health).toBe('healthy');
    s.runner.mode = 'unhealthy';
    await monitor.tick();
    await monitor.tick();
    expect((await s.env('production'))?.health).toBe('healthy');
    await monitor.tick();
    expect(await s.env('production')).toMatchObject({ health: 'unhealthy', consecutiveHealthFailures: 3 });
    s.runner.mode = 'healthy';
    await monitor.tick();
    expect(await s.env('production')).toMatchObject({ health: 'healthy', consecutiveHealthFailures: 0 });
  });

  it('creates the environment on the first manual deploy (A-41) and deploys a verified release to staging', async () => {
    const s = await released();
    await prisma.$transaction((db) => ensureEnvironmentRow(db, { organizationId: s.organizationId, projectId: s.project.id, name: 'staging' }));
    const staging = (await s.env('staging'))!;
    await expect(s.request({ environmentId: staging.id }, 'deploy', { releaseId: crypto.randomUUID() })).rejects.toMatchObject({ code: 'NOT_FOUND' });
    const deploy = await s.request({ projectId: s.project.id, name: 'staging' }, 'deploy', { releaseId: s.release.id });
    await s.lane.drain();
    expect((await prisma.deployment.findUniqueOrThrow({ where: { id: deploy.deploymentId } })).status).toBe('succeeded');
    expect(await s.env('staging')).toMatchObject({ status: 'running', currentReleaseId: s.release.id });
  });
});

describe('release run deadline (REQ-24, AC-11)', () => {
  it('times out retryably without touching staging', async () => {
    const s = await setup({ releaseRunTimeoutMs: 1_000, sandboxDelayMs: 300 });
    await s.orch.drain(7);
    const releaseTask = await s.byKey('release');
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: releaseTask.id, parentRunId: null } });
    expect(run).toMatchObject({ status: 'timed_out', failureCategory: 'timeout', retryable: true });
    expect(['queued', 'pending']).toContain(releaseTask.status);
    expect((await s.env('staging'))?.currentReleaseId ?? null).toBeNull();
    expect(await prisma.deployment.count({ where: { projectId: s.project.id } })).toBe(0);
  });
});
