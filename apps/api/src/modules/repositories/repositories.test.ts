import { writeFileSync, chmodSync } from 'node:fs';
import path from 'node:path';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  approvalListResponseSchema,
  approvalSchema,
  artifactDetailSchema,
  CHECK_LOG_CONTENT_TYPE,
  errorResponseSchema,
  projectDetailSchema,
  pullRequestDetailSchema,
  repositoryDetailSchema,
  repositoryListResponseSchema,
  runListResponseSchema,
  taskListResponseSchema,
} from '@aico/shared';
import {
  authed,
  createMemberSession,
  createTestApp,
  registerEngineeringTeam,
  registerPlanningTeam,
  setOrganization,
  signUp,
  startProject,
  testArtifactStore,
  testPrisma,
  type TestSession,
} from '../../../test/helpers.ts';
import { runEngineeringWork } from '../../../test/orchestration.ts';
import { gatedProject } from '../../../test/phase5.ts';
import { Prisma } from '@aico/database';
import { FAKE_OUTPUTS, FakeTransport } from '@aico/agent-runtime';
import { QUALITY_GATES } from '@aico/shared';

/** The fake plan's design, backend and frontend tasks (the Phase 4 shape): two pull requests, each reviewed (Phase 5). */
const threeTasks = () =>
  new FakeTransport({
    respond: (request) =>
      request.outputSchemaId === 'engineering_lead.technical_plan'
        ? {
            kind: 'output',
            output: { ...FAKE_OUTPUTS['engineering_lead.technical_plan'], engineeringTasks: FAKE_OUTPUTS['engineering_lead.technical_plan'].engineeringTasks.filter((t) => ['design-ui', 'api', 'web'].includes(t.key)) },
          }
        : { kind: 'fixture' },
  });

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const get = (session: TestSession, url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: authed(session.cookie) });

/** An organization whose project ran the whole flow: test plan, design spec, two reviewed and merged pull requests. */
async function engineeredProject() {
  const owner = await signUp(app);
  await setOrganization(owner.organizationId, { requirePlanApproval: false });
  await registerPlanningTeam(app, owner);
  await registerEngineeringTeam(app, owner);
  const project = await startProject(app, owner);
  await runEngineeringWork(project.id, { transport: threeTasks() });
  const repository = await testPrisma.repository.findUniqueOrThrow({ where: { projectId: project.id } });
  const prs = await testPrisma.pullRequest.findMany({ where: { projectId: project.id }, orderBy: { number: 'asc' }, include: { checkRuns: { orderBy: { id: 'asc' } } } });
  return { owner, project, repository, prs };
}

describe('GET /repositories and /repositories/:id (REQ-27)', () => {
  it('lists the project repository with pull request counts, and its detail with merged pull requests and branches', async () => {
    const { owner, project, repository, prs } = await engineeredProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const list = repositoryListResponseSchema.parse((await get(viewer, '/repositories')).json());
    expect(list.items).toHaveLength(1);
    expect(list.items[0]).toMatchObject({
      id: repository.id,
      project: { id: project.id, name: 'Todo app', status: 'completed' },
      provider: 'local',
      name: project.id,
      defaultBranch: 'main',
      status: 'ready',
      externalUrl: null,
      templateVersion: 4,
      pullRequestCounts: { open: 0, merged: 2, closed: 0 },
      mainSha: prs[1]!.mergedSha,
      failureDetail: null,
    });

    // The redundant per-status counts are gone (CR-9): pullRequestCounts is the one source.
    expect(list.items[0]).not.toHaveProperty('openPullRequestCount');
    expect(list.items[0]).not.toHaveProperty('mergedPullRequestCount');
    // S5-6: the secret fingerprint salt never leaves the worker's side of the database.
    const salt = (await testPrisma.repository.findUniqueOrThrow({ where: { id: repository.id } })).secretSalt;
    for (const url of ['/repositories', `/repositories/${repository.id}`]) expect((await get(owner, url)).body).not.toContain(salt);

    const detail = repositoryDetailSchema.parse((await get(viewer, `/repositories/${repository.id}`)).json());
    expect(detail).not.toHaveProperty('openPullRequestCount');
    expect(detail.pullRequests.map((pr) => [pr.number, pr.status, pr.mergeState, pr.checks.state, pr.task.delegationKey, pr.changedFiles])).toEqual([
      [2, 'merged', 'merged', 'passed', 'web', 2],
      [1, 'merged', 'merged', 'passed', 'api', 2],
    ]);
    expect(detail.branches.map((b) => b.name)).toEqual(['task/web-1', 'task/api-1']);
    expect(detail.nextCursor).toBeNull();

    const page = repositoryDetailSchema.parse((await get(viewer, `/repositories/${repository.id}?limit=1`)).json());
    expect(page.pullRequests).toHaveLength(1);
    const next = repositoryDetailSchema.parse((await get(viewer, `/repositories/${repository.id}?limit=1&cursor=${page.nextCursor}`)).json());
    expect(next.pullRequests.map((pr) => pr.number)).toEqual([1]);
    expect((await get(viewer, `/repositories/${repository.id}?limit=101`)).statusCode).toBe(400);
    expect((await get(viewer, '/repositories/not-a-uuid')).statusCode).toBe(400);
  });
});

describe('GET /pull-requests/:id (REQ-27)', () => {
  it('returns the task, agent, dependencies, checks, diff stats, summary and merge state', async () => {
    const { owner, prs } = await engineeredProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const web = prs[1]!;
    const detail = pullRequestDetailSchema.parse((await get(viewer, `/pull-requests/${web.id}`)).json());
    expect(detail).toMatchObject({
      number: 2,
      branch: 'task/web-1',
      status: 'merged',
      mergeState: 'merged',
      mergedSha: web.mergedSha,
      attempt: 1,
      maxAttempts: 3,
      traceIds: ['ST-1', 'ST-2'],
      agent: { role: 'FRONTEND', name: 'FRONTEND' },
      otherAttempts: [],
      stepTimeoutSeconds: 300,
      codeChangeArtifactVersion: 1,
      project: { status: 'completed' },
      repository: { provider: 'local', defaultBranch: 'main', externalUrl: null },
      checks: { state: 'passed' },
      // Phase 5 (REQ-61, AC-49).
      prePhase5: false,
      mergeReady: true,
      remediationRounds: 0,
      reviewedHeadSha: web.reviewedHeadSha,
      pendingApprovalId: null,
      acceptedGate: null,
      acceptanceCriteria: ['Both pages work end to end.'],
      defectCounts: { open: 0, blockingOpen: 0 },
    });
    expect(detail.gates.map((g) => [g.gate, g.required, g.status])).toEqual(QUALITY_GATES.map((gate) => [gate, true, 'passed']));
    expect(detail.gates.find((g) => g.gate === 'security_review')!.reviewId).toBe(detail.reviews.find((r) => r.kind === 'security')!.id);
    expect(detail.gates.find((g) => g.gate === 'install')!.checkRunId).toBe(detail.checkRuns.find((c) => c.step === 'install')!.id);
    expect(detail.reviews.map((r) => [r.kind, r.round, r.verdict, r.hasDocument]).sort()).toEqual([
      ['qa', 0, 'passed', true],
      ['security', 0, 'passed', true],
    ]);
    expect(detail.reviews.every((r) => r.agent !== null)).toBe(true);
    expect(detail.gatePolicy).toMatchObject({ v: 1, securityReview: true, qaReview: true, blockSeverity: 'high', maxRemediationRounds: 2 });
    expect(Number(detail.cost.codingUsd)).toBeGreaterThan(0);
    expect(Number(detail.cost.reviewUsd)).toBe(0.016);
    expect(detail.testPlanArtifactId).not.toBeNull();
    expect(detail.dependencies.map((d) => [d.assigneeRole, d.status]).sort()).toEqual([
      ['BACKEND', 'succeeded'],
      // Phase 5: the QA test plan (REQ-10).
      ['QA', 'succeeded'],
      ['UI_UX', 'succeeded'],
    ]);
    const sandbox = detail.checkRuns.filter((c) => ['install', 'build', 'lint', 'test'].includes(c.step));
    expect(sandbox.every((c) => c.timeoutSeconds === 300 && c.stepLimitSeconds === 300)).toBe(true);
    expect(detail.checkRuns.find((c) => c.step === 'secrets')).toMatchObject({ timeoutSeconds: null, stepLimitSeconds: null });
    expect(detail.checkRuns.map((c) => [c.step, c.status, c.trigger, c.logTruncated])).toEqual([
      ['secrets', 'passed', 'initial', false],
      ['install', 'passed', 'initial', false],
      ['build', 'passed', 'initial', false],
      ['lint', 'passed', 'initial', false],
      ['test', 'passed', 'initial', false],
      ['audit', 'passed', 'initial', false],
    ]);
    expect(sandbox.every((c) => c.exitCode === 0)).toBe(true);
    expect(detail.checks.steps.map((step) => step.step)).toEqual(['install', 'build', 'lint', 'test', 'audit', 'secrets']);
    expect(detail.diffStats.map((d) => d.path.startsWith('web/src/'))).toEqual([true, true]);
    expect(detail.codeChange.testsAdded).toHaveLength(1);
    expect(detail.body).toContain('written by an AI agent');
    expect(detail.codeChangeArtifactId).not.toBeNull();

    // The code_change artifact names its pull request and repository (UX §20 item 10).
    const artifact = artifactDetailSchema.parse((await get(viewer, `/artifacts/${detail.codeChangeArtifactId}`)).json());
    expect(artifact).toMatchObject({ kind: 'code_change', pullRequest: { id: web.id, number: 2, repositoryName: detail.repository.name } });
    const markdown = await get(viewer, `/artifacts/${detail.codeChangeArtifactId}/markdown`);
    expect(markdown.statusCode).toBe(200);
    expect(markdown.body).toContain('## Delivery');
    expect(markdown.body).toContain('- Pull request: #2');
    const spec = await testPrisma.artifact.findFirstOrThrow({ where: { projectId: detail.project.id, kind: 'design_spec' } });
    const specMarkdown = await get(viewer, `/artifacts/${spec.id}/markdown`);
    expect(specMarkdown.body).toContain('### SC-1: Submit a brief');
    expect(specMarkdown.headers['content-disposition']).toBe('attachment; filename="design_spec-v1.md"');
  });
});

describe('step limits and closed pull requests (CR-8, QA-3)', () => {
  it('reports the configured step limit, not a step shortened by the run deadline', async () => {
    const { owner, prs } = await engineeredProject();
    const pr = prs[1]!;
    const last = pr.checkRuns.at(-1)!;
    // A rebased re-check near the run deadline got only 42 s of the configured 300 s.
    const id = 'ffff0000-0000-7000-8000-00000000c0de'; // sorts after every real UUIDv7: the latest check run
    await testPrisma.checkRun.create({
      data: {
        id, organizationId: last.organizationId, projectId: last.projectId, pullRequestId: pr.id, runId: last.runId, headSha: pr.headSha,
        step: 'test', status: 'timed_out', trigger: 'rebased', durationMs: 42_000, exitCode: null, timeoutSeconds: 42, stepLimitSeconds: 300,
        logKey: last.logKey.replace(last.id, id), logSha256: last.logSha256, logSizeBytes: last.logSizeBytes, summary: 'npm test timed out',
      },
    });
    const detail = pullRequestDetailSchema.parse((await get(owner, `/pull-requests/${pr.id}`)).json());
    expect(detail.stepTimeoutSeconds).toBe(300);
    expect(detail.checkRuns.at(-1)).toMatchObject({ id, status: 'timed_out', timeoutSeconds: 42, stepLimitSeconds: 300 });
  });

  it('shows checks that never ran on a closed pull request as not_run, never pending', async () => {
    const { owner, project, repository, prs } = await engineeredProject();
    const merged = prs[1]!;
    // A second attempt closed by a cancel before any check ran on its head.
    const pr = await testPrisma.pullRequest.create({
      data: {
        organizationId: merged.organizationId, projectId: merged.projectId, repositoryId: merged.repositoryId, taskId: merged.taskId, runId: merged.runId,
        attempt: 2, number: 99, branch: 'task/web-2', title: merged.title, headSha: 'f'.repeat(40), baseSha: merged.baseSha, body: 'B',
        codeChange: merged.codeChange as object, diffStats: [], status: 'closed', closedReason: 'cancelled', closedAt: new Date(),
      },
    });
    const detail = pullRequestDetailSchema.parse((await get(owner, `/pull-requests/${pr.id}`)).json());
    expect(detail).toMatchObject({ status: 'closed', mergeState: 'closed_cancelled', checks: { state: 'not_run' } });
    const repo = repositoryDetailSchema.parse((await get(owner, `/repositories/${repository.id}`)).json());
    expect(repo.pullRequests.find((p) => p.id === pr.id)?.checks.state).toBe('not_run');
    const project_ = projectDetailSchema.parse((await get(owner, `/projects/${project.id}`)).json());
    expect(project_.tasks.find((t) => t.latestPullRequest?.id === pr.id)?.latestPullRequest?.checkSummary.state).toBe('not_run');
  });
});

describe('GET /check-runs/:id/log (REQ-27, AC-17)', () => {
  it('serves the verified log as a plain-text attachment, and refuses a tampered one', async () => {
    const { owner, prs } = await engineeredProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const check = prs[0]!.checkRuns.find((c) => c.step === 'test')!;
    const response = await get(viewer, `/check-runs/${check.id}/log`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe(CHECK_LOG_CONTENT_TYPE);
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    expect(response.headers['content-disposition']).toBe(`attachment; filename="pr-1-test-${check.id.slice(0, 8)}.log"`);
    expect(response.body).toContain('npm test');
    expect(response.rawPayload.length).toBe(check.logSizeBytes);

    const file = path.join(testArtifactStore.root, check.logKey);
    chmodSync(file, 0o600);
    writeFileSync(file, '<script>alert(1)</script>');
    const tampered = await get(viewer, `/check-runs/${check.id}/log`);
    expect(tampered.statusCode).toBe(500);
    expect(errorResponseSchema.parse(tampered.json()).error.code).toBe('ARTIFACT_UNAVAILABLE');
    expect(tampered.body).not.toContain('script');
    expect((await get(viewer, '/check-runs/01920000-0000-7000-8000-000000000000/log')).statusCode).toBe(404);
  });
});

describe('project detail, board and runs (UX §20 items 6–8)', () => {
  it('shows each coding task’s latest pull request, the repository and the run fields', async () => {
    const { owner, project, repository, prs } = await engineeredProject();
    const detail = projectDetailSchema.parse((await get(owner, `/projects/${project.id}`)).json());
    expect(detail).toMatchObject({ repositoryId: repository.id, repository: { id: repository.id, provider: 'local', status: 'ready' }, pendingApproval: null });
    const web = detail.tasks.find((t) => t.delegationKey === 'web')!;
    expect(web.latestPullRequest).toMatchObject({ id: prs[1]!.id, number: 2, branch: 'task/web-1', status: 'merged', mergeState: 'merged', checkSummary: { state: 'passed' } });
    expect(web.earlierPullRequests).toEqual([]);
    expect(detail.tasks.find((t) => t.delegationKey === 'design-ui')!.latestPullRequest).toBeNull();
    expect(web.latestPullRequest).toMatchObject({ gateState: 'passed', openDefectCount: 0 });
    const codingRun = detail.runs.find((r) => r.taskId === web.id)!;
    expect(codingRun).toMatchObject({ failureDetail: null, guardrailReasons: [], runTimeoutSeconds: 7200, failedStep: null, purpose: 'task', parentRunId: null, round: 0 });
    // Phase 5 (REQ-55): the project's runs are top-level; review runs are counted on their coding run; totals cover all.
    expect(detail.runs.every((r) => r.purpose === 'task')).toBe(true);
    expect(codingRun).toMatchObject({ reviewRunCount: 2, reviewCostUsd: '0.016000' });
    expect(detail.totals.runCount).toBe(detail.runs.length);
    const allCost = await testPrisma.costRecord.aggregate({ where: { projectId: project.id }, _sum: { costUsd: true } });
    expect(detail.totals.costUsd).toBe(allCost._sum.costUsd!.toFixed(6));
    expect(detail.tasks.find((t) => t.delegationKey === 'qa-test-plan')).toMatchObject({ assigneeRole: 'QA', outputSchemaId: 'qa.test_plan', estimate: null, parentRole: 'ENGINEERING_LEAD' });

    const board = taskListResponseSchema.parse((await get(owner, `/tasks?projectId=${project.id}&assigneeRole=FRONTEND`)).json());
    expect(board.items[0]!.latestPullRequest).toEqual({ id: prs[1]!.id, number: 2, mergeState: 'merged', baseBranch: 'main' });
    const runs = runListResponseSchema.parse((await get(owner, `/runs?projectId=${project.id}`)).json());
    expect(runs.items.every((r) => Array.isArray(r.guardrailReasons))).toBe(true);
    // Agent Activity lists review runs with their purpose, parent and round (REQ-55, REQ-72).
    const reviewRuns = runs.items.filter((r) => r.parentRunId === codingRun.id);
    expect(reviewRuns.map((r) => [r.purpose, r.round, r.status]).sort()).toEqual([
      ['qa_review', 0, 'succeeded'],
      ['security_review', 0, 'succeeded'],
    ]);
  });
});

describe('failed checks on runs and logs (frontend contract)', () => {
  it('reports the failing step on the run and whether a log was capped', async () => {
    const owner = await signUp(app);
    await setOrganization(owner.organizationId, { requirePlanApproval: false });
    await registerPlanningTeam(app, owner);
    await registerEngineeringTeam(app, owner);
    const project = await startProject(app, owner);
    await runEngineeringWork(project.id, { sandbox: (r) => (r.step === 'test' ? { status: 'failed', exitCode: 1, log: 'x'.repeat(300 * 1024) } : { status: 'passed' }) });
    const runs = runListResponseSchema.parse((await get(owner, `/runs?projectId=${project.id}`)).json());
    const failed = runs.items.filter((r) => r.failureDetail === 'checks_failed');
    expect(failed.length).toBeGreaterThan(0);
    expect(failed.every((r) => r.failedStep === 'test')).toBe(true);
    const detail = projectDetailSchema.parse((await get(owner, `/projects/${project.id}`)).json());
    expect(detail.runs.find((r) => r.failureDetail === 'checks_failed')?.failedStep).toBe('test');
    const pr = await testPrisma.pullRequest.findFirstOrThrow({ where: { projectId: project.id } });
    const prDetail = pullRequestDetailSchema.parse((await get(owner, `/pull-requests/${pr.id}`)).json());
    expect(prDetail.checkRuns.find((c) => c.step === 'test')).toMatchObject({ status: 'failed', logTruncated: true });
    expect(prDetail.checkRuns.find((c) => c.step === 'install')).toMatchObject({ logTruncated: false });
  });
});

describe('technical-plan approval through /approvals (AC-5)', () => {
  it('lists it with its payload; a viewer is refused; an admin approves only its tasks', async () => {
    const owner = await signUp(app);
    await setOrganization(owner.organizationId, { requirePlanApproval: true });
    await registerPlanningTeam(app, owner);
    await registerEngineeringTeam(app, owner);
    const project = await startProject(app, owner);
    await runEngineeringWork(project.id);
    const plan = approvalListResponseSchema.parse((await get(owner, '/approvals?status=pending')).json()).items[0]!;
    expect(plan.kind).toBe('project_plan');
    expect((await app.inject({ method: 'POST', url: `/api/v1/approvals/${plan.id}/approve`, headers: authed(owner.cookie) })).statusCode).toBe(200);
    await runEngineeringWork(project.id);

    const pending = approvalListResponseSchema.parse((await get(owner, '/approvals?status=pending')).json());
    expect(pending.pendingCount).toBe(1);
    const technical = pending.items[0]!;
    if (technical.kind !== 'technical_plan') throw new Error('expected a technical_plan approval');
    expect(technical.payload.tasks.map((t) => [t.key, t.runnable, t.agentName])).toEqual([
      ['qa-test-plan', true, 'QA'],
      ['design-ui', true, 'UI_UX'],
      ['api', true, 'BACKEND'],
      ['web', true, 'FRONTEND'],
      ['security-review', true, 'SECURITY'],
      ['qa', true, 'QA'],
    ]);
    expect(technical.payload.tasks[0]!.estimate).toBeNull();
    expect(technical.payload.engineeringLead.name).toBe('ENGINEERING_LEAD');
    const planArtifact = artifactDetailSchema.parse((await get(owner, `/artifacts/${technical.payload.technicalPlanArtifactId}`)).json());
    expect(planArtifact.kind).toBe('technical_plan');

    const detail = projectDetailSchema.parse((await get(owner, `/projects/${project.id}`)).json());
    expect(detail.pendingApproval).toMatchObject({ id: technical.id, kind: 'technical_plan', createdAt: technical.createdAt });
    expect(detail.tasks.find((t) => t.delegationKey === 'api')).toMatchObject({ status: 'awaiting_approval', approvalKind: 'technical_plan' });
    const board = taskListResponseSchema.parse((await get(owner, `/tasks?projectId=${project.id}&status=awaiting_approval`)).json());
    expect(board.items.map((t) => t.approvalKind)).toEqual(Array.from({ length: 6 }, () => 'technical_plan'));

    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await app.inject({ method: 'POST', url: `/api/v1/approvals/${technical.id}/approve`, headers: authed(viewer.cookie) })).statusCode).toBe(403);
    const stranger = await signUp(app);
    expect((await app.inject({ method: 'POST', url: `/api/v1/approvals/${technical.id}/approve`, headers: authed(stranger.cookie) })).statusCode).toBe(404);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const approved = await app.inject({ method: 'POST', url: `/api/v1/approvals/${technical.id}/approve`, headers: authed(admin.cookie) });
    expect(approved.statusCode).toBe(200);
    expect(approvalSchema.parse(approved.json())).toMatchObject({ kind: 'technical_plan', status: 'approved' });
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'approval.approved', targetId: technical.id } })).toBe(1);
    await runEngineeringWork(project.id);
    expect((await testPrisma.project.findUniqueOrThrow({ where: { id: project.id } })).status).toBe('completed');
    expect(await testPrisma.pullRequest.count({ where: { projectId: project.id, status: 'merged' } })).toBe(4);
  });
});

describe('pull request quality gate on the detail (REQ-61, AC-49)', () => {
  it('reports the gates, reviews, defect counts and merge readiness of a gated pull request', async () => {
    const { owner, pullRequestId } = await gatedProject(app, { scenario: 'exhaust' });
    const detail = pullRequestDetailSchema.parse((await get(owner, `/pull-requests/${pullRequestId}`)).json());
    expect(detail).toMatchObject({ prePhase5: false, mergeReady: false, status: 'open', mergeState: 'awaiting_decision', pendingApprovalId: expect.any(String), acceptedGate: null });
    expect(detail.gates.map((g) => g.gate)).toEqual([...QUALITY_GATES]);
    expect(detail.gates.find((g) => g.gate === 'security_review')).toMatchObject({ status: 'changes_requested', required: true });
    expect(detail.reviews.length).toBeGreaterThan(0);
    expect(detail.defectCounts.blockingOpen).toBeGreaterThan(0);
  });

  it('marks a pull request without a policy snapshot as pre-Phase-5 with no gates', async () => {
    const { owner, pullRequestId } = await gatedProject(app);
    await testPrisma.pullRequest.update({ where: { id: pullRequestId }, data: { gatePolicy: Prisma.DbNull } });
    const detail = pullRequestDetailSchema.parse((await get(owner, `/pull-requests/${pullRequestId}`)).json());
    expect(detail).toMatchObject({ prePhase5: true, gates: [], gatePolicy: null });
  });
});
