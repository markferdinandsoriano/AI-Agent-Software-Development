import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { FAKE_OUTPUTS, FakeTransport, type FakeResponder, type FakeScenario } from '@aico/agent-runtime';
import { createPrismaClient, ensureEnvironmentRow, type Prisma } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { deployScriptsDir, FakeDeploymentRunner, type FakeDeploymentOptions, FakeSandboxRunner, type FakeSandboxResponder } from '@aico/execution-sandbox';
import { GitProviderError, LocalGitProvider } from '@aico/git-provider';
import { createLogger } from '@aico/observability';
import type { ArtifactStore } from '@aico/artifact-store';
import {
  DEFAULT_QUALITY_POLICY,
  DEFAULT_RELEASE_POLICY,
  type EngineeringLeadTechnicalPlanOutput,
  environmentHostname,
  environmentUrl,
  productionReleasePayloadSchema,
  type ReleasePolicy,
  type TechnicalPlanPayload,
  USAGE_DEFERRAL,
} from '@aico/shared';
import { createAgent, createCompany, createProject, testArtifactStore, uniqueQueue } from '../test/fixtures.ts';
import { cancelDeployment, cancelProject, createReleaseTask, decideApproval, onReleasePolicyChanged, requestDeployment, retryTask } from './control.ts';
import { makeWaitingProductionJobsDue } from './delivery-rules.ts';
import { DEFAULT_DEPLOY_CONCURRENCY, DeploymentLane, HealthMonitor, reconcileEnvironments } from './deployments/lane.ts';
import { DeploymentOperations, type DeploymentRuntimeOptions, SimulatedCrash } from './deployments/operations.ts';
import { StaticGitProviderResolver } from './git-providers.ts';
import { Orchestrator } from './orchestrator.ts';
import { claimDeployJobs } from './queue.ts';
import { writePendingFinalReports } from './release/report.ts';
import type * as UsageWindows from './usage-windows.ts';

/**
 * QA-1: the host window table is shared by every test file running in parallel, so exhausting Claude for real would stall
 * other files. This file's module instance of `exhaustedProviders` can be told to report Claude exhausted instead, only
 * while `preflightExhaustion.when()` holds (a release run of one test's project); otherwise it reads the table.
 */
const preflightExhaustion = vi.hoisted(() => ({ when: null as null | (() => Promise<boolean>), resetsAt: new Date(0) }));
vi.mock('./usage-windows.ts', async (importOriginal) => {
  const original = await importOriginal<typeof UsageWindows>();
  return {
    ...original,
    exhaustedProviders: async (db: Parameters<typeof original.exhaustedProviders>[0]) => {
      const real = await original.exhaustedProviders(db);
      if (preflightExhaustion.when && (await preflightExhaustion.when())) {
        const map = new Map(real);
        map.set('anthropic', { window: 'five_hour', resetsAt: preflightExhaustion.resetsAt });
        return map;
      }
      return real;
    },
  };
});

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
    engineering: { gitProviders: new StaticGitProviderResolver(local), sandbox, workspaceRoot: path.join(root, 'work'), stepTimeoutMs: 60_000, mergePollMs: 20, reviewCallTimeoutMs: 30_000, decisionReserveMs: 1_000 },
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
    // ADR 0020: the branch the release was cut from.
    expect(payload.targetBranch).toBe('main');
    expect(payload).toMatchObject({ askedBecause: 'always', trigger: 'release_pipeline', releaseId: release!.id, verdict: 'passed', openBlockingReleaseDefectIds: [], reportVersion: 1 });
    // S6-2: the staging link is the environment's own hostname on its port.
    expect(payload.stagingUrl).toBe(environmentUrl(s.project.id, 'staging', (await s.env('staging'))!.port!));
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
    await tx((db) => retryTask(db, { organizationId: s.organizationId, taskId: release!.taskId, queue: s.orch.queue }));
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

  it('requires the stricter of the approval snapshot and the live policy approver role (S6-8)', async () => {
    const s = await setup({ policy: { productionApproval: 'always', approverRole: 'ADMIN' } });
    const admin = await member(s.organizationId, 'ADMIN');
    await s.orch.drain();
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    expect(productionReleasePayloadSchema.parse(approval.payload).policy.approverRole).toBe('ADMIN');
    // The owner raised the role after the approval was asked: the live policy wins for approve and reject.
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, productionApproval: 'always', approverRole: 'OWNER' } } });
    await expect(decide(s, approval.id, admin.id, 'ADMIN', 'approve')).rejects.toMatchObject({ code: 'APPROVER_ROLE_REQUIRED', details: { approverRole: 'OWNER' } });
    await expect(decide(s, approval.id, admin.id, 'ADMIN', 'reject', 'No.')).rejects.toMatchObject({ code: 'APPROVER_ROLE_REQUIRED' });
    // Lowered again, but the snapshot said OWNER: still the stricter one.
    await prisma.organization.update({ where: { id: s.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, productionApproval: 'always', approverRole: 'ADMIN' } } });
    await prisma.approval.update({ where: { id: approval.id }, data: { payload: { ...(approval.payload as object), policy: { productionApproval: 'always', approverRole: 'OWNER', separationOfDuties: false } } } });
    await expect(decide(s, approval.id, admin.id, 'ADMIN', 'approve')).rejects.toMatchObject({ code: 'APPROVER_ROLE_REQUIRED', details: { approverRole: 'OWNER' } });
    expect((await decide(s, approval.id, s.userId, 'OWNER', 'approve')).changed).toBe(true);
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
    // S6-4: generic criteria naming the defect; its title (probe and test output) stays in the inert inputs JSON only.
    const fixDefect = await prisma.defect.findFirstOrThrow({ where: { source: 'smoke', task: { projectId: s.project.id } } });
    expect(fix.acceptanceCriteria).toEqual([`Resolve release defect ${fixDefect.id} listed in inputs.releaseDefects`]);
    expect(fix.acceptanceCriteria.join('\n')).not.toContain(fixDefect.title);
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
    await tx((db) => retryTask(db, { organizationId: s.organizationId, taskId: release!.taskId, queue: s.orch.queue }));
    await s.orch.drain();
    expect((await releases(s.project.id)).map((r) => [r.candidate, r.status, r.fixRound])).toEqual([
      [1, 'verification_failed', 0],
      [2, 'released', 0],
    ]);
  });

  it('fixes a security release finding in one round, reports it fixed on rc.2, and asks a person before production (S6-11)', async () => {
    const s = await setup({ scenario: 'release_fixed_round1' });
    await s.orch.drain();
    let all = await releases(s.project.id);
    expect(all.map((r) => [r.tag, r.status])).toEqual([
      ['v0.1.0-rc.1', 'superseded'],
      ['v0.1.0-rc.2', 'verified'],
    ]);
    expect(await prisma.task.count({ where: { projectId: s.project.id, delegationKey: 'release-fix-1-security' } })).toBe(1);
    const defect = await prisma.defect.findFirstOrThrow({ where: { releaseId: all[0]!.id, source: 'release_security_review' } });
    expect(defect.status).toBe('fixed');
    expect(['high', 'critical']).toContain(defect.severity);
    expect(defect.releaseReviewId).not.toBeNull();
    // A model reported the high finding fixed: under risk_accepted (the default) production waits for a person.
    expect(DEFAULT_RELEASE_POLICY.productionApproval).toBe('risk_accepted');
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    const payload = productionReleasePayloadSchema.parse(approval.payload);
    expect(payload).toMatchObject({ askedBecause: 'accepted_risk', releaseId: all[1]!.id, openBlockingReleaseDefectIds: [] });
    expect(payload.defectsInScope).toEqual([expect.objectContaining({ defectId: defect.id, status: 'fixed', release: true })]);
    await decide(s, approval.id, s.userId, 'OWNER', 'approve');
    await s.orch.drain();
    all = await releases(s.project.id);
    expect(all.map((r) => [r.tag, r.status])).toEqual([
      ['v0.1.0-rc.1', 'superseded'],
      ['v0.1.0-rc.2', 'released'],
    ]);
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

  it('waits for a reviewer’s usage window to reset without spending an attempt, then releases (Phase 7, REQ-47, AC-37)', async () => {
    let limited = 0;
    const resetsAt = new Date(Date.now() + 2 * 3_600_000);
    const s = await setup({ respond: (r) => (r.outputSchemaId === 'qa.release_verification' && limited++ === 0 ? { kind: 'rate_limited', window: 'five_hour', resetsAt } : { kind: 'fixture' }) });
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ phase: 'waiting_for_usage_window', waitingProvider: 'anthropic' });
    const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, payload: { path: ['taskId'], equals: release!.taskId } }, orderBy: { createdAt: 'desc' } });
    // CR-2: the reviewer's deferral counts toward the REQ-50 cap.
    expect(job).toMatchObject({ status: 'queued', attempts: 0, deferrals: 1 });
    expect(job.runAfter.getTime()).toBeGreaterThanOrEqual(resetsAt.getTime() + 5_000);
    expect(await prisma.agentRun.findFirstOrThrow({ where: { taskId: release!.taskId, purpose: 'release_qa_verification' } })).toMatchObject({ status: 'deferred' });
    // At the reset the release continues (a new candidate) and is released.
    await s.makeDue();
    await s.orch.drain();
    expect((await prisma.project.findUniqueOrThrow({ where: { id: s.project.id } })).status).toBe('completed');
    expect((await releases(s.project.id)).at(-1)).toMatchObject({ status: 'released', waitingProvider: null });
  });

  it('fails the release run as a retryable model_error at the consecutive-deferral cap of a reviewer signal (CR-2, REQ-50)', async () => {
    const resetsAt = new Date(Date.now() + 2 * 3_600_000);
    // Both reviewers hit the signal, so no reviewer call completes (a completed one would reset the count, QA-1).
    const s = await setup({
      respond: (r) => (r.outputSchemaId === 'qa.release_verification' || r.outputSchemaId === 'security.release_review' ? { kind: 'rate_limited', window: 'five_hour', resetsAt } : { kind: 'fixture' }),
    });
    await s.orch.drain();
    const [waiting] = await releases(s.project.id);
    expect(waiting).toMatchObject({ phase: 'waiting_for_usage_window', waitingProvider: 'anthropic' });
    const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, payload: { path: ['taskId'], equals: waiting!.taskId } }, orderBy: { createdAt: 'desc' } });
    expect(job.deferrals).toBe(1);
    // Ten consecutive deferrals already: the next reviewer signal fails the run instead of requeueing it again.
    await prisma.job.update({ where: { id: job.id }, data: { deferrals: USAGE_DEFERRAL.maxConsecutiveDeferrals } });
    await s.makeDue();
    await s.orch.drain();
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: waiting!.taskId, parentRunId: null }, orderBy: { createdAt: 'desc' } });
    expect(run).toMatchObject({ status: 'failed', failureCategory: 'model_error', retryable: true, failureMessage: expect.stringMatching(/kept reporting its usage limit/) });
    const after = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(after).toMatchObject({ status: 'queued', deferrals: 0, attempts: 1 });
    expect(await prisma.task.findUniqueOrThrow({ where: { id: waiting!.taskId } })).toMatchObject({ status: 'queued' });
    // The candidate that hit the cap no longer shows as waiting for the window (the run resumed with a new candidate).
    const all = await releases(s.project.id);
    expect(all.length).toBeGreaterThan(1);
    expect(all.at(-1)).toMatchObject({ phase: 'reviewing', waitingProvider: null });
    expect(all.filter((r) => r.phase === 'waiting_for_usage_window' || r.waitingProvider !== null)).toEqual([]);
  });

  it('counts a signal round even when a reviewer call completed in it: 9 earlier deferrals give 10, the next signal round fails (REQ-50)', async () => {
    const resetsAt = new Date(Date.now() + 2 * 3_600_000);
    let qaCalls = 0;
    // Round 1: the QA reviewer's call hits the signal. Round 2: its first call completes (an invalid answer) and the
    // correction hits the signal. Round 3: the signal again.
    const s = await setup({
      respond: (r) => {
        if (r.outputSchemaId !== 'qa.release_verification') return { kind: 'fixture' };
        qaCalls++;
        return qaCalls === 2 ? { kind: 'invalid' } : { kind: 'rate_limited', window: 'five_hour', resetsAt };
      },
    });
    await s.orch.drain();
    const [waiting] = await releases(s.project.id);
    const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, payload: { path: ['taskId'], equals: waiting!.taskId } }, orderBy: { createdAt: 'desc' } });
    expect(job.deferrals).toBe(1);
    await prisma.job.update({ where: { id: job.id }, data: { deferrals: 9 } });
    await s.makeDue();
    await s.orch.drain();
    expect(qaCalls).toBe(3);
    // The cap is checked before counting (as on the coding path): 9 prior deferrals still wait, and count 10.
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(10);
    expect((await releases(s.project.id)).at(-1)).toMatchObject({ phase: 'waiting_for_usage_window', waitingProvider: 'anthropic' });
    // The 11th consecutive signal round fails the release run, retryable.
    await s.makeDue();
    await s.orch.drain();
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: waiting!.taskId, parentRunId: null }, orderBy: { createdAt: 'desc' } });
    expect(run).toMatchObject({ status: 'failed', failureCategory: 'model_error', retryable: true });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(0);
  });

  it('resets the count after a reviews round with no signal, then counts the next signal round from 1 (REQ-50)', async () => {
    const resetsAt = new Date(Date.now() + 2 * 3_600_000);
    let qaCalls = 0;
    // Round 1: signal. Round 2: the QA call fails (a transport error, no signal): the round finished and the run is
    // retried. Round 3: signal.
    const s = await setup({
      respond: (r) => {
        if (r.outputSchemaId !== 'qa.release_verification') return { kind: 'fixture' };
        qaCalls++;
        return qaCalls === 2 ? { kind: 'error' } : { kind: 'rate_limited', window: 'five_hour', resetsAt };
      },
    });
    await s.orch.drain();
    const [waiting] = await releases(s.project.id);
    const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, payload: { path: ['taskId'], equals: waiting!.taskId } }, orderBy: { createdAt: 'desc' } });
    await prisma.job.update({ where: { id: job.id }, data: { deferrals: 9 } });
    await s.makeDue();
    await s.orch.drain();
    expect(qaCalls).toBe(2);
    const failedRound = await prisma.agentRun.findFirstOrThrow({ where: { taskId: waiting!.taskId, parentRunId: null }, orderBy: { createdAt: 'desc' } });
    expect(failedRound).toMatchObject({ status: 'failed', failureDetail: 'review_unavailable', retryable: true });
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(0);
    await s.makeDue();
    await s.orch.drain();
    expect(qaCalls).toBe(3);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(1);
    expect((await releases(s.project.id)).at(-1)).toMatchObject({ phase: 'waiting_for_usage_window' });
  });

  it('reaches the cap when one reviewer always completes and the other always signals (REQ-50)', { timeout: 240_000 }, async () => {
    const resetsAt = new Date(Date.now() + 2 * 3_600_000);
    const s = await setup({ respond: (r) => (r.outputSchemaId === 'qa.release_verification' ? { kind: 'rate_limited', window: 'five_hour', resetsAt } : { kind: 'fixture' }) });
    await s.orch.drain();
    const [first] = await releases(s.project.id);
    const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, payload: { path: ['taskId'], equals: first!.taskId } }, orderBy: { createdAt: 'desc' } });
    for (let round = 1; round < USAGE_DEFERRAL.maxConsecutiveDeferrals; round++) {
      expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(round);
      await s.makeDue();
      await s.orch.drain();
    }
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).deferrals).toBe(USAGE_DEFERRAL.maxConsecutiveDeferrals);
    await s.makeDue();
    await s.orch.drain();
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: first!.taskId, parentRunId: null }, orderBy: { createdAt: 'desc' } });
    expect(run).toMatchObject({ status: 'failed', failureCategory: 'model_error', retryable: true, failureMessage: expect.stringMatching(/kept reporting its usage limit/) });
    // The security reviewer did complete calls in those rounds; they no longer keep the release looping.
    expect(await prisma.agentRun.count({ where: { taskId: first!.taskId, purpose: 'release_security_review', status: 'succeeded' } })).toBeGreaterThan(0);
  });

  it('keeps waiting on a reviewer provider exhausted at preflight, never counting it or failing (QA-1, REQ-50)', { timeout: 240_000 }, async () => {
    const s = await setup();
    preflightExhaustion.resetsAt = new Date(Date.now() + 2 * 3_600_000);
    preflightExhaustion.when = async () => (await prisma.task.count({ where: { projectId: s.project.id, kind: 'release', status: 'running' } })) > 0;
    try {
      await s.orch.drain();
      const [first] = await releases(s.project.id);
      expect(first).toMatchObject({ phase: 'waiting_for_usage_window', waitingProvider: 'anthropic' });
      const job = await prisma.job.findFirstOrThrow({ where: { queue: s.queue, payload: { path: ['taskId'], equals: first!.taskId } }, orderBy: { createdAt: 'desc' } });
      for (let round = 0; round < USAGE_DEFERRAL.maxConsecutiveDeferrals; round++) {
        await s.makeDue();
        await s.orch.drain();
      }
      const after = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
      // 11 preflight waits: none counted, no attempt spent, the release still waits.
      expect(after).toMatchObject({ status: 'queued', deferrals: 0, attempts: 0 });
      expect((await releases(s.project.id)).at(-1)).toMatchObject({ phase: 'waiting_for_usage_window', waitingProvider: 'anthropic' });
      expect(await prisma.agentRun.count({ where: { taskId: first!.taskId, parentRunId: null, status: 'failed' } })).toBe(0);
      // No reviewer run was started: the preflight makes no call.
      expect(await prisma.agentRun.count({ where: { taskId: first!.taskId, parentRunId: { not: null } } })).toBe(0);
    } finally {
      preflightExhaustion.when = null;
    }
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

  it('removes the image of a candidate that failed verification beyond the retention (F5, AC-42)', async () => {
    const s = await setup({ deploy: { mode: 'smoke_fail' }, policy: { maxFixRounds: 0 }, runtime: { imageRetention: 0 } });
    await s.orch.drain();
    const [rc1] = await releases(s.project.id);
    expect(rc1).toMatchObject({ status: 'verification_failed' });
    // No deploy succeeded, so nothing else would have pruned it; staging never switched to it.
    expect((await s.env('staging'))?.currentReleaseId ?? null).toBeNull();
    expect(rc1!.imageRemovedAt).not.toBeNull();
    expect(s.runner.images.has(rc1!.imageId!)).toBe(false);
  });

  it('prunes images of releases that ended elsewhere at worker start (F5)', async () => {
    const s = await setup({ policy: { productionApproval: 'always' }, runtime: { imageRetention: 0 } });
    await s.orch.drain();
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    // Rejected in the API (which never runs Podman); staging stops serving it.
    await decide(s, approval.id, s.userId, 'OWNER', 'reject', 'Not this one.');
    const staging = (await s.env('staging'))!;
    await prisma.environment.update({ where: { id: staging.id }, data: { currentReleaseId: null, currentDeploymentId: null, desiredState: 'stopped', status: 'empty' } });
    const [rc1] = await releases(s.project.id);
    expect(s.runner.images.has(rc1!.imageId!)).toBe(true);
    await reconcileEnvironments({ prisma, operations: s.operations, logger, deployQueue: s.deployQueue });
    expect((await releases(s.project.id))[0]!.imageRemovedAt).not.toBeNull();
    expect(s.runner.images.has(rc1!.imageId!)).toBe(false);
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
  const crash = { afterSwitchCommit: false, beforeStopPod: false };
  async function released(deploy?: FakeDeploymentOptions) {
    const s = await setup({
      ...(deploy ? { deploy } : {}),
      runtime: {
        leaseMs: 300,
        hooks: {
          afterSwitchCommit: async () => {
            if (!crash.afterSwitchCommit) return;
            crash.afterSwitchCommit = false;
            throw new SimulatedCrash();
          },
          beforeStopPod: async () => {
            if (!crash.beforeStopPod) return;
            crash.beforeStopPod = false;
            throw new SimulatedCrash();
          },
        },
      },
    });
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release?.status).toBe('released');
    const admin = await member(s.organizationId, 'ADMIN');
    const request = (
      target: { environmentId: string } | { projectId: string; name: 'staging' | 'production' },
      action: 'deploy' | 'rollback' | 'stop' | 'start',
      extra: { releaseId?: string; reason?: string; role?: 'OWNER' | 'ADMIN'; max?: number; orgMax?: number } = {},
    ) =>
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
          ...(extra.orgMax !== undefined ? { maxEnvironmentsPerOrganization: extra.orgMax } : {}),
          deployQueue: s.deployQueue,
        }),
      );
    /** Gives production an earlier release to roll back to: another candidate of the same image, its pod long removed. */
    const withPrevious = async () => {
      const production = (await s.env('production'))!;
      const earlier = await prisma.release.create({
        data: {
          organizationId: release!.organizationId,
          projectId: release!.projectId,
          repositoryId: release!.repositoryId,
          taskId: release!.taskId,
          runId: release!.runId,
          version: '0.0.9',
          candidate: 1,
          tag: 'v0.0.9-rc.1',
          commitSha: release!.commitSha,
          status: 'verified',
          imageId: release!.imageId,
          policy: release!.policy as Prisma.InputJsonValue,
          changelog: release!.changelog as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
      const deployed = await prisma.deployment.create({
        data: { organizationId: s.organizationId, projectId: s.project.id, environmentId: production.id, releaseId: earlier.id, action: 'deploy', trigger: 'manual', requestedById: s.userId, status: 'succeeded', finishedAt: new Date() },
        select: { id: true },
      });
      await prisma.environment.update({ where: { id: production.id }, data: { previousReleaseId: earlier.id, previousDeploymentId: deployed.id } });
      return { production, earlierId: earlier.id };
    };
    return { ...s, release: release!, admin, request, withPrevious };
  }

  it('starts and stops staging through the lane, refusing repeats, a busy environment and full capacity', async () => {
    const s = await released();
    const staging = (await s.env('staging'))!;
    await expect(s.request({ environmentId: staging.id }, 'start', { max: 1 })).rejects.toMatchObject({ code: 'ENVIRONMENT_CAPACITY', details: { reason: 'capacity', limit: 'host', max: 1 } });
    // S6-3: production holds the organization's only slot; the host has room.
    await expect(s.request({ environmentId: staging.id }, 'start', { orgMax: 1 })).rejects.toMatchObject({ code: 'ENVIRONMENT_CAPACITY', details: { reason: 'capacity', limit: 'organization', max: 1 } });
    // F6: the release stopped staging's edge with it; its port stays the environment's.
    expect(s.runner.environments.get(staging.id)).toMatchObject({ edgeRunning: false, port: staging.port });
    const started = await s.request({ environmentId: staging.id }, 'start', { orgMax: 2 });
    expect(started).toMatchObject({ status: 'queued', environmentName: 'staging', approvalId: null });
    await expect(s.request({ environmentId: staging.id }, 'stop')).rejects.toMatchObject({ code: 'DEPLOYMENT_IN_PROGRESS', details: { reason: 'in_progress' } });
    expect(await s.lane.drain()).toBe(1);
    expect(await prisma.deployment.findUniqueOrThrow({ where: { id: started.deploymentId } })).toMatchObject({ status: 'succeeded', trigger: 'manual', requestedById: s.admin.id });
    expect(await s.env('staging')).toMatchObject({ status: 'running', desiredState: 'running', currentReleaseId: s.release.id, port: staging.port });
    // The start ran the edge again on the same port, for the environment's own hostname (S6-2).
    expect(s.runner.environments.get(staging.id)).toMatchObject({ edgeRunning: true, port: staging.port, hostname: environmentHostname(s.project.id, 'staging') });
    await expect(s.request({ environmentId: staging.id }, 'start')).rejects.toMatchObject({ details: { reason: 'already_running' } });
    const stopped = await s.request({ projectId: s.project.id, name: 'staging' }, 'stop');
    await s.lane.drain();
    expect(await prisma.deployment.findUniqueOrThrow({ where: { id: stopped.deploymentId } })).toMatchObject({ status: 'succeeded', releaseId: null });
    expect(await s.env('staging')).toMatchObject({ status: 'stopped', desiredState: 'stopped', port: staging.port });
    expect(s.runner.environments.get(staging.id)?.edgeRunning).toBe(false);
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
    // F11: it passed the health probe and the platform probes, so it is healthy now, not unknown until the monitor's tick.
    const after = (await s.env('staging'))!;
    expect(after).toMatchObject({ status: 'running', currentReleaseId: s.release.id, health: 'healthy', consecutiveHealthFailures: 0 });
    expect(after.healthCheckedAt).not.toBeNull();
  });

  it('a stop that crashes before touching the pod leaves the environment stopped, never started again by reconcile (S6-9)', async () => {
    const s = await released();
    const production = (await s.env('production'))!;
    const stop = await s.request({ environmentId: production.id }, 'stop');
    crash.beforeStopPod = true;
    await expect(s.lane.drain()).rejects.toBeInstanceOf(SimulatedCrash);
    // The transaction that started the stop committed its desired state and its row; Podman was not touched yet.
    expect(await s.env('production')).toMatchObject({ desiredState: 'stopped' });
    expect((await prisma.deployment.findUniqueOrThrow({ where: { id: stop.deploymentId } })).status).toBe('running');
    expect(s.runner.pods.get(`aico-${production.currentDeploymentId}`)?.running).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 400));
    await reconcileEnvironments({ prisma, operations: s.operations, logger, deployQueue: s.deployQueue });
    expect(await prisma.deployment.findUniqueOrThrow({ where: { id: stop.deploymentId } })).toMatchObject({ status: 'failed', failureDetail: 'interrupted' });
    expect(await prisma.deployment.count({ where: { environmentId: production.id, trigger: 'reconcile' } })).toBe(0);
    // Podman is made to match: the pod and the edge are stopped, nothing is served.
    expect(await s.env('production')).toMatchObject({ desiredState: 'stopped', status: 'stopped' });
    expect(s.runner.pods.get(`aico-${production.currentDeploymentId}`)?.running).toBe(false);
    expect(s.runner.environments.get(production.id)).toMatchObject({ edgeRunning: false, upstream: null });
  });

  it('starts a rollback within one poll while a slow deploy holds a lane slot (F4)', async () => {
    const gate: { environmentId: string | null; open: () => void; opened: Promise<void> } = { environmentId: null, open: () => undefined, opened: Promise.resolve() };
    gate.opened = new Promise<void>((resolve) => (gate.open = resolve));
    const s = await released({
      respond: (op, request) =>
        op === 'probe' && gate.environmentId !== null && (request as { environmentId: string }).environmentId === gate.environmentId
          ? gate.opened.then(() => ({ ok: true, failures: [], log: '[slow probe] passed\n', infrastructure: false }))
          : undefined,
    });
    const staging = (await s.env('staging'))!;
    const production = (await s.env('production'))!;
    gate.environmentId = staging.id;
    const pollIntervalMs = 500;
    // The default concurrency: a slow operation leaves room for a rollback or a stop.
    const lane = new DeploymentLane({ prisma, operations: s.operations, logger, queue: s.deployQueue, workerId: 'lane-f4', pollIntervalMs, maxRunningEnvironments: s.maxRunningEnvironments });
    expect(DEFAULT_DEPLOY_CONCURRENCY).toBe(2);
    const statusOf = async (id: string) => (await prisma.deployment.findUniqueOrThrow({ where: { id } })).status;
    const until = async (check: () => Promise<boolean>, ms: number) => {
      const end = Date.now() + ms;
      while (Date.now() < end) {
        if (await check()) return true;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      return false;
    };
    const slow = await s.request({ environmentId: staging.id }, 'start');
    lane.start();
    try {
      expect(await until(async () => (await statusOf(slow.deploymentId)) === 'running', 5_000)).toBe(true);
      await s.withPrevious();
      const rollback = await s.request({ environmentId: production.id }, 'rollback');
      const requested = Date.now();
      expect(await until(async () => (await statusOf(rollback.deploymentId)) !== 'queued', pollIntervalMs * 2)).toBe(true);
      expect(Date.now() - requested).toBeLessThan(pollIntervalMs * 2);
      expect(await until(async () => (await statusOf(rollback.deploymentId)) === 'succeeded', 5_000)).toBe(true);
      expect(await statusOf(slow.deploymentId)).toBe('running');
    } finally {
      gate.open();
      await lane.stop();
    }
    expect(await statusOf(slow.deploymentId)).toBe('succeeded');
  });
});

describe('the deployments lane claim (F4)', () => {
  it('claims rollbacks and stops before older deploys, then by age', async () => {
    const s = await setup();
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    const staging = (await s.env('staging'))!;
    const production = (await s.env('production'))!;
    const request = async (environmentId: string, action: 'deploy' | 'rollback' | 'stop', seconds: number) => {
      const deployment = await prisma.deployment.create({
        data: { organizationId: s.organizationId, projectId: s.project.id, environmentId, releaseId: action === 'stop' ? null : release!.id, action, trigger: 'manual', requestedById: s.userId, status: 'queued' },
        select: { id: true },
      });
      return prisma.job.create({
        data: { organizationId: s.organizationId, projectId: s.project.id, queue: s.deployQueue, kind: 'deploy', payload: { deploymentId: deployment.id }, runAfter: new Date(Date.now() - 600_000 + seconds * 1000), idempotencyKey: `deploy:${deployment.id}` },
        select: { id: true },
      });
    };
    const deploy = await request(staging.id, 'deploy', 1);
    const rollback = await request(production.id, 'rollback', 2);
    const stop = await request(staging.id, 'stop', 3);
    const malformed = await prisma.job.create({
      data: { organizationId: s.organizationId, projectId: s.project.id, queue: s.deployQueue, kind: 'deploy', payload: { deploymentId: 'not-a-uuid' }, runAfter: new Date(Date.now() - 600_000), idempotencyKey: crypto.randomUUID() },
      select: { id: true },
    });
    const claim = (limit: number) => claimDeployJobs(prisma, { queue: s.deployQueue, workerId: 'lane', limit, leaseMs: 60_000 });
    expect((await claim(1)).map((j) => j.id)).toEqual([rollback.id]);
    expect((await claim(1)).map((j) => j.id)).toEqual([stop.id]);
    // Then by age: the malformed payload (dead-lettered, not returned) and the deploy.
    expect((await claim(5)).map((j) => j.id)).toEqual([deploy.id]);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: malformed.id } })).status).toBe('dead');
  });
});

describe('pending final release reports (F9)', () => {
  it('a release whose report keeps failing never holds back the others (21 failing, 20 per tick)', async () => {
    const s = await setup();
    await s.orch.drain();
    // Reports other tests left pending are written (or counted as failed) first: they sort behind untried releases.
    await writePendingFinalReports(prisma, s.store, { limit: 1000 });
    const [base] = await releases(s.project.id);
    const clone = (n: number) =>
      prisma.release.create({
        data: {
          organizationId: base!.organizationId,
          projectId: base!.projectId,
          repositoryId: base!.repositoryId,
          taskId: base!.taskId,
          runId: base!.runId,
          version: '9.0.0',
          candidate: n,
          tag: `v9.0.0-rc.${n}`,
          commitSha: base!.commitSha,
          status: 'build_failed',
          policy: base!.policy as Prisma.InputJsonValue,
          changelog: base!.changelog as Prisma.InputJsonValue,
        },
        select: { id: true },
      });
    const failing: string[] = [];
    for (let n = 1; n <= 21; n++) failing.push((await clone(n)).id);
    const good = (await clone(22)).id;
    const broken = new Proxy(s.store, {
      get(target, property) {
        if (property === 'put') {
          return async (key: string, bytes: Uint8Array) => {
            const text = Buffer.from(bytes).toString('utf8');
            if (failing.some((id) => text.includes(id))) throw new Error('store unavailable');
            return target.put(key, bytes);
          };
        }
        const value = Reflect.get(target, property) as unknown;
        return typeof value === 'function' ? (value as (...args: unknown[]) => unknown).bind(target) : value;
      },
    }) as ArtifactStore;
    const warnings: unknown[] = [];
    const warnLogger = { ...logger, warn: (payload: unknown) => warnings.push(payload) } as unknown as typeof logger;
    // First tick: the 20 oldest pending (all failing) fail, each counted and logged at warn.
    expect(await writePendingFinalReports(prisma, broken, { logger: warnLogger })).toBe(0);
    expect(warnings).toHaveLength(20);
    expect(await prisma.release.count({ where: { id: { in: failing }, finalReportAttempts: 1, finalReportFailedAt: { not: null } } })).toBe(20);
    // Second tick: the untried ones go first; the good release gets its final report.
    expect(await writePendingFinalReports(prisma, broken, { logger: warnLogger })).toBe(1);
    expect(await prisma.releaseReport.count({ where: { releaseId: good, stage: 'final' } })).toBe(1);
    expect((await prisma.release.findUniqueOrThrow({ where: { id: good } })).finalReportAt).not.toBeNull();
    expect(await prisma.release.count({ where: { id: { in: failing }, finalReportAt: null } })).toBe(21);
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

describe('pipeline deployments that never start (CR-2)', () => {
  /** Holds an environment's operation lease as another (manual) operation would, so the pipeline's deploy stays `busy`. */
  async function holdEnvironment(s: Awaited<ReturnType<typeof setup>>, name: 'staging' | 'production'): Promise<string> {
    const env = await tx((db) => ensureEnvironmentRow(db, { organizationId: s.organizationId, projectId: s.project.id, name }));
    await prisma.environment.update({ where: { id: env.id }, data: { leaseToken: crypto.randomUUID(), leaseExpiresAt: new Date(Date.now() + 60 * 60_000) } });
    return env.id;
  }

  it('a release run that times out while staging is busy ends its deployment cancelled (interrupted) and gives the slot back', async () => {
    const s = await setup({ releaseRunTimeoutMs: 4_000 });
    const stagingId = await holdEnvironment(s, 'staging');
    await s.orch.drain();
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: (await s.byKey('release')).id, parentRunId: null }, orderBy: { createdAt: 'asc' } });
    expect(run).toMatchObject({ status: 'timed_out', retryable: true });
    const deployments = await prisma.deployment.findMany({ where: { environmentId: stagingId } });
    expect(deployments.map((d) => [d.action, d.trigger, d.status, d.failureDetail])).toEqual([['deploy', 'release_pipeline', 'cancelled', 'interrupted']]);
    expect(deployments[0]!.finishedAt).not.toBeNull();
    // The reserved slot is free again, and nothing refuses the next operation as in progress.
    expect(await prisma.environment.findUniqueOrThrow({ where: { id: stagingId } })).toMatchObject({ desiredState: 'stopped' });
    expect(await prisma.deployment.count({ where: { projectId: s.project.id, status: 'queued' } })).toBe(0);
  });

  it('a production promotion stopped while production is busy leaves no queued row and releases the slot it reserved', async () => {
    const s = await setup({ policy: { productionApproval: 'always' } });
    await s.orch.drain();
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    await decide(s, approval.id, s.userId, 'OWNER', 'approve');
    const productionId = await holdEnvironment(s, 'production');
    const shutdown = new AbortController();
    const watcher = (async () => {
      for (let i = 0; i < 400 && !shutdown.signal.aborted; i++) {
        if ((await prisma.deployment.count({ where: { environmentId: productionId, status: 'queued' } })) > 0) {
          // The slot was reserved before the row was written.
          expect((await prisma.environment.findUniqueOrThrow({ where: { id: productionId } })).desiredState).toBe('running');
          shutdown.abort();
          return true;
        }
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
      return false;
    })();
    const [job] = await s.orch.claim(1);
    expect(await s.orch.process(job!, shutdown.signal)).toBe('requeued');
    expect(await watcher).toBe(true);
    const deployments = await prisma.deployment.findMany({ where: { environmentId: productionId } });
    expect(deployments.map((d) => [d.action, d.status, d.failureDetail])).toEqual([['deploy', 'cancelled', null]]);
    expect(await prisma.environment.findUniqueOrThrow({ where: { id: productionId } })).toMatchObject({ desiredState: 'stopped', currentReleaseId: null });
    expect(await prisma.deployment.count({ where: { projectId: s.project.id, status: 'queued' } })).toBe(0);
    // Once the other operation is gone, the requeued run promotes the same release.
    await prisma.environment.update({ where: { id: productionId }, data: { leaseToken: null, leaseExpiresAt: null } });
    await s.orch.drain();
    expect((await releases(s.project.id))[0]).toMatchObject({ status: 'released', candidate: 1 });
    expect(await s.env('production')).toMatchObject({ desiredState: 'running', status: 'running' });
  });

  it('keeps the slot of a production that already served a release when a later promotion is stopped', async () => {
    const s = await setup({ policy: { productionApproval: 'always' } });
    await s.orch.drain();
    const approval = await prisma.approval.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'production_release', status: 'pending' } });
    await decide(s, approval.id, s.userId, 'OWNER', 'approve');
    const productionId = await holdEnvironment(s, 'production');
    // Production is desired running from an earlier release (its pod stopped meanwhile, e.g. a failed host).
    await prisma.environment.update({ where: { id: productionId }, data: { desiredState: 'running', status: 'stopped' } });
    const shutdown = new AbortController();
    const watcher = (async () => {
      for (let i = 0; i < 400; i++) {
        if ((await prisma.deployment.count({ where: { environmentId: productionId, status: 'queued' } })) > 0) return shutdown.abort();
        await new Promise((resolve) => setTimeout(resolve, 25));
      }
    })();
    const [job] = await s.orch.claim(1);
    await s.orch.process(job!, shutdown.signal);
    await watcher;
    expect(await prisma.deployment.count({ where: { environmentId: productionId, status: 'queued' } })).toBe(0);
    expect((await prisma.environment.findUniqueOrThrow({ where: { id: productionId } })).desiredState).toBe('running');
  });
});

describe('candidate tags left by a crashed cut (CR-4)', () => {
  /** Runs the project until the release task is the next due job, then plants candidate tags at the repository's root commit. */
  async function plantTags(s: Awaited<ReturnType<typeof setup>>, candidates: number[], at: 'root' | 'main' = 'root'): Promise<string> {
    for (let i = 0; i < 100; i++) {
      const release = await prisma.task.findFirst({ where: { projectId: s.project.id, delegationKey: 'release' } });
      if (release?.status === 'queued') break;
      if ((await s.orch.drain(1)) === 0) break;
    }
    expect((await s.byKey('release')).status).toBe('queued');
    const gitDir = s.local.repositoryPath(s.project.id);
    const root = execFileSync('git', ['--git-dir', gitDir, ...(at === 'root' ? ['rev-list', '--max-parents=0', 'main'] : ['rev-parse', 'main'])], { encoding: 'utf8' }).trim().split('\n')[0]!;
    for (const n of candidates) execFileSync('git', ['--git-dir', gitDir, 'update-ref', `refs/tags/v0.1.0-rc.${n}`, root]);
    return root;
  }

  it('moves past a candidate tag at another commit with no Release row, and adopts nothing it did not cut', async () => {
    const s = await setup();
    const root = await plantTags(s, [1]);
    await s.orch.drain();
    const [release, ...others] = await releases(s.project.id);
    expect(others).toHaveLength(0);
    expect(release).toMatchObject({ version: '0.1.0', candidate: 2, tag: 'v0.1.0-rc.2', status: 'released', finalTag: 'v0.1.0' });
    expect(s.tags()).toEqual(['v0.1.0', 'v0.1.0-rc.1', 'v0.1.0-rc.2']);
    // The foreign tag is left where it was.
    expect(await s.local.tagSha(s.project.id, 'v0.1.0-rc.1')).toBe(root);
    expect(await s.local.tagSha(s.project.id, 'v0.1.0-rc.2')).toBe(release!.commitSha);
  });

  it('adopts a candidate tag already at main (a cut that crashed after tagging)', async () => {
    const s = await setup();
    const main = await plantTags(s, [1], 'main');
    await s.orch.drain();
    const [release] = await releases(s.project.id);
    expect(release).toMatchObject({ candidate: 1, tag: 'v0.1.0-rc.1', commitSha: main, status: 'released' });
    expect(s.tags()).toEqual(['v0.1.0', 'v0.1.0-rc.1']);
  });

  it('gives up after a bounded number of foreign candidate tags (provider_refused, no Release row)', async () => {
    const s = await setup();
    await plantTags(s, [1, 2, 3, 4, 5]);
    await s.orch.drain(1);
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: (await s.byKey('release')).id, parentRunId: null } });
    expect(run).toMatchObject({ status: 'failed', failureDetail: 'provider_refused', retryable: false });
    expect(await prisma.release.count({ where: { projectId: s.project.id } })).toBe(0);
    expect(s.tags()).toEqual(['v0.1.0-rc.1', 'v0.1.0-rc.2', 'v0.1.0-rc.3', 'v0.1.0-rc.4', 'v0.1.0-rc.5']);
  });

  it('fails at once on a refused token: one createTag call, no candidate skipped (CR-6)', async () => {
    const s = await setup();
    await plantTags(s, []);
    const createTag = vi.spyOn(s.local, 'createTag').mockRejectedValue(new GitProviderError('provider_refused', "GitHub refused the worker's token while creating the release tag.", false));
    await s.orch.drain(1);
    expect(createTag).toHaveBeenCalledTimes(1);
    expect(createTag.mock.calls[0]?.[0]).toMatchObject({ tag: 'v0.1.0-rc.1' });
    const run = await prisma.agentRun.findFirstOrThrow({ where: { taskId: (await s.byKey('release')).id, parentRunId: null } });
    expect(run).toMatchObject({ status: 'failed', failureDetail: 'provider_refused', retryable: false });
    expect(await prisma.release.count({ where: { projectId: s.project.id } })).toBe(0);
    expect(s.tags()).toEqual([]);
  });
});
