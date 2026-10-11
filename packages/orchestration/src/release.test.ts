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
import { cancelProject, createReleaseTask, decideApproval, requestDeployment, retryTask } from './control.ts';
import { makeWaitingProductionJobsDue } from './delivery-rules.ts';
import { DeploymentLane, HealthMonitor, reconcileEnvironments } from './deployments/lane.ts';
import { DeploymentOperations, type DeploymentRuntimeOptions } from './deployments/operations.ts';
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
let nextPort = 20900 + Math.floor(Math.random() * 20) * 4;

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
}

async function setup(options: Setup = {}) {
  const root = mkdtempSync(path.join(scratch, 'rel-'));
  const local = new LocalGitProvider({ reposDir: path.join(root, 'repos') });
  const sandbox = new FakeSandboxRunner({ respond: options.sandbox });
  const runner = new FakeDeploymentRunner(options.deploy);
  const store = testArtifactStore();
  const portFrom = nextPort;
  nextPort += 4;
  const operations = new DeploymentOperations(prisma, store, logger, {
    runner,
    portRange: { from: portFrom, to: portFrom + 3 },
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
