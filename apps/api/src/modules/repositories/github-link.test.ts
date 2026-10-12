import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  createBranchResponseSchema,
  DEFAULT_RELEASE_POLICY,
  errorResponseSchema,
  projectDetailSchema,
  pullRequestDetailSchema,
  repositoryDetailSchema,
  repositoryGitHubBranchListResponseSchema,
  repositoryJobPayloadSchema,
  repositoryListResponseSchema,
  repositorySummarySchema,
  runListResponseSchema,
  taskListResponseSchema,
} from '@aico/shared';
import { createMemberSession, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';
import { FakeGitHub, sha } from '../../../test/github.ts';
import { connectedOrganization, del, get, githubApp, post, project, put, startCoding } from '../../../test/github-fixtures.ts';

const fake = new FakeGitHub();
let app: FastifyInstance;
beforeAll(async () => {
  app = await githubApp(fake);
});
afterAll(() => app.close());

const errorOf = (body: string) => errorResponseSchema.parse(JSON.parse(body)).error;
const link = (session: TestSession, projectId: string, payload: unknown) => post(app, session, `/projects/${projectId}/repository/link`, payload);

/** A connected organization with a GitHub repository `app` and an eligible project "Todo App!". */
async function setup(label: string) {
  const org = await connectedOrganization(app, fake, label);
  const repo = fake.repository(org.login, 'app', { branches: ['develop'] });
  const p = await project(app, org.owner);
  return { ...org, repo, project: p };
}

/** Links `repo` to the project with an existing branch, then marks it ready as the worker's link job would. */
async function linkedReady(s: Awaited<ReturnType<typeof setup>>, branch = 'develop') {
  const response = await link(s.owner, s.project.id, { githubRepositoryId: String(s.repo.id), targetBranch: { existing: branch } });
  expect(response.statusCode, response.body).toBe(201);
  const id = repositorySummarySchema.parse(response.json()).id;
  await testPrisma.repository.update({ where: { id }, data: { status: 'ready', mainSha: s.repo.branches.get(branch)!.sha } });
  await testPrisma.job.updateMany({ where: { projectId: s.project.id, kind: 'repository' }, data: { status: 'done' } });
  return id;
}

async function openPullRequest(s: { owner: TestSession; project: { id: string } }, repositoryId: string) {
  const { taskId, runId } = await startCoding(app, s.owner, s.project.id, 'succeeded');
  return testPrisma.pullRequest.create({
    data: {
      organizationId: s.owner.organizationId,
      projectId: s.project.id,
      repositoryId,
      taskId,
      runId,
      attempt: 1,
      number: 1,
      branch: 'task/api-1',
      title: 'API',
      headSha: sha('head'),
      baseSha: sha('base'),
      body: 'Body',
      codeChange: { summary: 's', approach: 'a', testsAdded: [], followUps: [] },
    },
  });
}

describe('POST /projects/:id/repository/link (REQ-14, AC-17–AC-21)', () => {
  it('creates aico/<slug> from the default branch, stores a provisioning linked repository, enqueues one link job and audits', async () => {
    const s = await setup('link-create');
    const response = await link(s.owner, s.project.id, { githubRepositoryId: String(s.repo.id), targetBranch: { create: { name: 'aico/todo-app', from: 'main' } } });
    expect(response.statusCode, response.body).toBe(201);
    const summary = repositorySummarySchema.parse(response.json());
    expect(summary).toMatchObject({
      project: { id: s.project.id, name: 'Todo App!' },
      provider: 'github',
      origin: 'linked',
      status: 'provisioning',
      name: 'app',
      defaultBranch: 'main',
      targetBranch: 'aico/todo-app',
      pendingTargetBranch: null,
      githubOwner: s.login,
      createdTargetBranch: true,
      templateVersion: null,
      externalUrl: `https://github.com/${s.login}/app`,
      checkCapabilities: null,
      failureDetail: null,
    });
    expect(s.repo.branches.get('aico/todo-app')?.sha).toBe(s.repo.branches.get('main')?.sha);
    const jobs = await testPrisma.job.findMany({ where: { projectId: s.project.id, kind: 'repository' } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({ queue: 'repositories', status: 'queued', maxAttempts: 3, organizationId: s.owner.organizationId });
    expect(repositoryJobPayloadSchema.parse(jobs[0]!.payload)).toEqual({ repositoryId: summary.id, operation: 'link' });
    const row = await testPrisma.repository.findUniqueOrThrow({ where: { id: summary.id } });
    expect(row.githubRepositoryId).toBe(BigInt(s.repo.id));
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: s.owner.organizationId, action: 'repository.linked' } });
    expect(audit).toMatchObject({
      targetType: 'repository',
      targetId: summary.id,
      metadata: { projectId: s.project.id, projectName: 'Todo App!', fullName: `${s.login}/app`, targetBranch: 'aico/todo-app', createdBranch: true },
    });
    // Reads carry the new fields (AC-45); the project is no longer linkable.
    const detail = repositoryDetailSchema.parse((await get(app, s.owner, `/repositories/${summary.id}`)).json());
    expect(detail).toMatchObject({ origin: 'linked', targetBranch: 'aico/todo-app', targetChangeBlockedReason: 'updating' });
    expect(repositoryListResponseSchema.parse((await get(app, s.owner, '/repositories')).json()).items[0]).toMatchObject({ origin: 'linked', targetBranch: 'aico/todo-app' });
    expect((await get(app, s.owner, `/projects/${s.project.id}`)).json()).toMatchObject({
      linkable: false,
      repository: { id: summary.id, origin: 'linked', targetBranch: 'aico/todo-app', githubOwner: s.login, status: 'provisioning' },
    });
  });

  it('lets the unique index decide two concurrent links of one GitHub repository (AC-18)', async () => {
    const s = await setup('link-race');
    const p5 = await project(app, s.owner, 'Second');
    const body = { githubRepositoryId: String(s.repo.id), targetBranch: { existing: 'main' } };
    const responses = await Promise.all([link(s.owner, s.project.id, body), link(s.owner, p5.id, body)]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    const lost = responses.find((r) => r.statusCode === 409)!;
    expect(errorOf(lost.body).details).toEqual({ reason: 'repository_already_linked' });
    expect(await testPrisma.repository.count({ where: { organizationId: s.owner.organizationId } })).toBe(1);
    expect(await testPrisma.job.count({ where: { organizationId: s.owner.organizationId, kind: 'repository' } })).toBe(1);
    // A later attempt for the project that lost (either may win the race) is refused before any GitHub call.
    const winner = await testPrisma.repository.findFirstOrThrow({ where: { organizationId: s.owner.organizationId }, select: { projectId: true } });
    const loser = winner.projectId === s.project.id ? p5.id : s.project.id;
    const calls = fake.calls.length;
    const again = await link(s.owner, loser, body);
    expect(errorOf(again.body).details).toEqual({ reason: 'repository_already_linked' });
    expect(fake.calls.length).toBe(calls);
  });

  it('lets the project unique index decide two concurrent links to one project', async () => {
    const s = await setup('link-race-project');
    const other = fake.repository(s.login, 'other');
    const responses = await Promise.all([
      link(s.owner, s.project.id, { githubRepositoryId: String(s.repo.id), targetBranch: { existing: 'main' } }),
      link(s.owner, s.project.id, { githubRepositoryId: String(other.id), targetBranch: { existing: 'main' } }),
    ]);
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    expect(errorOf(responses.find((r) => r.statusCode === 409)!.body).details).toEqual({ reason: 'project_repository_exists' });
  });

  it('refuses ineligible projects, roles, other organizations and GitHub refusals with nothing written', async () => {
    const s = await setup('link-refusals');
    const body = { githubRepositoryId: String(s.repo.id), targetBranch: { existing: 'main' } };
    const coding = await project(app, s.owner, 'Coding');
    await startCoding(app, s.owner, coding.id);
    const cancelled = await project(app, s.owner, 'Cancelled');
    await testPrisma.project.update({ where: { id: cancelled.id }, data: { status: 'cancelled', cancelledAt: new Date() } });
    const withRepo = await project(app, s.owner, 'With repo');
    await testPrisma.repository.create({ data: { organizationId: s.owner.organizationId, projectId: withRepo.id, provider: 'local', name: withRepo.id, templateVersion: 4 } });
    for (const [projectId, reason] of [
      [coding.id, 'project_coding_started'],
      [cancelled.id, 'project_not_open'],
      [withRepo.id, 'project_repository_exists'],
    ] as const) {
      const response = await link(s.owner, projectId, body);
      expect(response.statusCode, reason).toBe(409);
      expect(errorOf(response.body)).toMatchObject({ code: 'CONFLICT', details: { reason } });
    }
    const viewer = await createMemberSession(app, s.owner.organizationId, 'VIEWER');
    expect((await link(viewer, s.project.id, body)).statusCode).toBe(403);
    // Another organization's project: 404 before any GitHub call (AC-19).
    const b = await connectedOrganization(app, fake, 'link-refusals-b');
    const calls = fake.calls.length;
    expect((await link(b.owner, s.project.id, body)).statusCode).toBe(404);
    expect(fake.calls.length).toBe(calls);
    // Validation (AC-22).
    for (const bad of [{ ...body, targetBranch: { existing: 'task/api-1' } }, { ...body, targetBranch: { create: { name: 'a..b', from: 'main' } } }, { ...body, githubRepositoryId: 'x' }]) {
      expect((await link(s.owner, s.project.id, bad)).statusCode).toBe(400);
    }
    // GitHub refusals.
    s.repo.branches.set('release', { sha: sha('release'), protected: true, checks: ['ci'] });
    s.repo.branches.set('ours', { sha: sha('ours'), protected: true, checks: ['aico/checks'] });
    const foreign = fake.repository('not-our-owner', 'theirs');
    const refusals: [unknown, number, string][] = [
      [{ githubRepositoryId: String(foreign.id), targetBranch: { existing: 'main' } }, 404, 'github_not_found'],
      [{ githubRepositoryId: '999999999', targetBranch: { existing: 'main' } }, 404, 'github_not_found'],
      [{ ...body, targetBranch: { existing: 'nope' } }, 404, 'branch_not_found'],
      [{ ...body, targetBranch: { create: { name: 'aico/x', from: 'nope' } } }, 404, 'branch_not_found'],
      [{ ...body, targetBranch: { existing: 'release' } }, 409, 'target_branch_protected'],
      [{ ...body, targetBranch: { create: { name: 'develop', from: 'main' } } }, 409, 'branch_exists'],
    ];
    for (const [payload, status, reason] of refusals) {
      const response = await link(s.owner, s.project.id, payload);
      expect(response.statusCode, reason).toBe(status);
      expect(errorOf(response.body).details, reason).toEqual({ reason });
    }
    expect(s.repo.branches.get('release')).toMatchObject({ protected: true, checks: ['ci'] });
    expect(await testPrisma.repository.count({ where: { projectId: s.project.id } })).toBe(0);
    expect(await testPrisma.auditLog.count({ where: { organizationId: s.owner.organizationId, action: 'repository.linked' } })).toBe(0);
    // A branch the platform already protects is accepted (A-3).
    expect((await link(s.owner, s.project.id, { ...body, targetBranch: { existing: 'ours' } })).statusCode).toBe(201);
  });

  it('needs a usable connection', async () => {
    const owner = await signUp(app, { organizationName: 'Link no connection' });
    const p = await project(app, owner);
    const response = await link(owner, p.id, { githubRepositoryId: '1', targetBranch: { existing: 'main' } });
    expect(response.statusCode).toBe(409);
    expect(errorOf(response.body).code).toBe('GITHUB_NOT_CONNECTED');
  });
});

describe('link retry and removal (REQ-19, REQ-20, AC-24, AC-25)', () => {
  it('checks a failed link again and refuses one that is not failed', async () => {
    const s = await setup('retry');
    const id = await linkedReady(s);
    expect(errorOf((await post(app, s.owner, `/repositories/${id}/link/retry`)).body).details).toEqual({ reason: 'repository_not_failed' });
    await testPrisma.repository.update({ where: { id }, data: { status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'not_npm' } });
    expect((await get(app, s.owner, `/repositories/${id}`)).json()).toMatchObject({ failureDetail: 'link_incompatible', incompatibleReason: 'not_npm', targetChangeBlockedReason: 'link_failed' });
    const viewer = await createMemberSession(app, s.owner.organizationId, 'VIEWER');
    expect((await post(app, viewer, `/repositories/${id}/link/retry`)).statusCode).toBe(403);
    const response = await post(app, s.owner, `/repositories/${id}/link/retry`);
    expect(response.statusCode).toBe(202);
    expect(repositorySummarySchema.parse(response.json())).toMatchObject({ status: 'provisioning', failureDetail: null, incompatibleReason: null });
    expect(await testPrisma.job.count({ where: { projectId: s.project.id, kind: 'repository', status: 'queued' } })).toBe(1);
    expect(await testPrisma.auditLog.count({ where: { organizationId: s.owner.organizationId, action: 'repository.link_retried', targetId: id } })).toBe(1);
  });

  it('removes a failed, unused link so the project can be linked again', async () => {
    const s = await setup('remove');
    const response = await link(s.owner, s.project.id, { githubRepositoryId: String(s.repo.id), targetBranch: { existing: 'main' } });
    const id = repositorySummarySchema.parse(response.json()).id;
    expect(errorOf((await del(app, s.owner, `/projects/${s.project.id}/repository/link`)).body).details).toEqual({ reason: 'repository_not_failed' });
    await testPrisma.repository.update({ where: { id }, data: { status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'no_lockfile' } });
    // Its link job is still pending: in use.
    expect(errorOf((await del(app, s.owner, `/projects/${s.project.id}/repository/link`)).body).details).toEqual({ reason: 'repository_in_use' });
    await testPrisma.job.updateMany({ where: { projectId: s.project.id, kind: 'repository' }, data: { status: 'dead' } });
    const viewer = await createMemberSession(app, s.owner.organizationId, 'VIEWER');
    expect((await del(app, viewer, `/projects/${s.project.id}/repository/link`)).statusCode).toBe(403);
    expect((await del(app, s.owner, `/projects/${s.project.id}/repository/link`)).statusCode).toBe(204);
    expect(await testPrisma.repository.count({ where: { id } })).toBe(0);
    expect((await testPrisma.auditLog.findFirstOrThrow({ where: { action: 'repository.link_removed', targetId: id } })).metadata).toMatchObject({ projectId: s.project.id, fullName: `${s.login}/app` });
    expect((await get(app, s.owner, `/projects/${s.project.id}`)).json()).toMatchObject({ linkable: true, repository: null });
    expect((await del(app, s.owner, `/projects/${s.project.id}/repository/link`)).statusCode).toBe(404);
    // A failed link with a pull request is in use.
    const again = repositorySummarySchema.parse((await link(s.owner, s.project.id, { githubRepositoryId: String(s.repo.id), targetBranch: { existing: 'main' } })).json());
    await testPrisma.job.updateMany({ where: { projectId: s.project.id, kind: 'repository' }, data: { status: 'dead' } });
    await testPrisma.repository.update({ where: { id: again.id }, data: { status: 'failed', failureDetail: 'provider_refused' } });
    await openPullRequest(s, again.id);
    expect(errorOf((await del(app, s.owner, `/projects/${s.project.id}/repository/link`)).body).details).toEqual({ reason: 'repository_in_use' });
  });
});

describe('GitHub branches of a repository (REQ-21, REQ-22, AC-26, AC-27)', () => {
  it('pages branches for every member with target, default and protection marks', async () => {
    const s = await setup('branches');
    const id = await linkedReady(s);
    for (let i = 0; i < 30; i += 1) s.repo.branches.set(`feature/${String(i).padStart(2, '0')}`, { sha: sha(`f${i}`), protected: false, checks: null });
    const viewer = await createMemberSession(app, s.owner.organizationId, 'VIEWER');
    const first = repositoryGitHubBranchListResponseSchema.parse((await get(app, viewer, `/repositories/${id}/branches`)).json());
    expect(first.items).toHaveLength(30);
    expect(first.nextCursor).toBe('2');
    expect(first.items.find((b) => b.name === 'develop')).toMatchObject({ isTarget: true, isDefault: false, protection: 'none' });
    const second = repositoryGitHubBranchListResponseSchema.parse((await get(app, viewer, `/repositories/${id}/branches?cursor=2`)).json());
    expect(second.items.map((b) => b.name)).toEqual(['feature/29', 'main']);
    expect(second.items.find((b) => b.name === 'main')).toMatchObject({ isDefault: true, isTarget: false });
    expect(second.nextCursor).toBeNull();
  });

  it('answers 404 for local repositories and other organizations before calling GitHub', async () => {
    const s = await setup('branches-404');
    const local = await testPrisma.repository.create({ data: { organizationId: s.owner.organizationId, projectId: s.project.id, provider: 'local', name: s.project.id, templateVersion: 4, status: 'ready' } });
    const response = await get(app, s.owner, `/repositories/${local.id}/branches`);
    expect(response.statusCode).toBe(404);
    expect(errorOf(response.body).details).toEqual({ reason: 'branches_unavailable' });
    expect(errorOf((await put(app, s.owner, `/repositories/${local.id}/target-branch`, { branch: 'develop' })).body).details).toEqual({ reason: 'branches_unavailable' });
    const b = await connectedOrganization(app, fake, 'branches-404-b');
    const calls = fake.calls.length;
    expect((await get(app, b.owner, `/repositories/${local.id}/branches`)).statusCode).toBe(404);
    expect(fake.calls.length).toBe(calls);
  });

  it('creates branches from a branch or a commit and audits them', async () => {
    const s = await setup('create-branch');
    const id = await linkedReady(s);
    const created = await post(app, s.owner, `/repositories/${id}/branches`, { name: 'feature/x', from: { branch: 'main' } });
    expect(created.statusCode, created.body).toBe(201);
    expect(createBranchResponseSchema.parse(created.json())).toEqual({ name: 'feature/x', sha: s.repo.branches.get('main')!.sha });
    expect(s.repo.branches.get('feature/x')?.sha).toBe(s.repo.branches.get('main')!.sha);
    expect((await testPrisma.auditLog.findFirstOrThrow({ where: { action: 'repository.branch_created', targetId: id } })).metadata).toEqual({ projectId: s.project.id, branch: 'feature/x', from: 'main' });
    const again = await post(app, s.owner, `/repositories/${id}/branches`, { name: 'feature/x', from: { branch: 'main' } });
    expect(again.statusCode).toBe(409);
    expect(errorOf(again.body).details).toEqual({ reason: 'branch_exists' });
    const developSha = s.repo.branches.get('develop')!.sha;
    expect((await post(app, s.owner, `/repositories/${id}/branches`, { name: 'from-sha', from: { sha: developSha } })).json()).toEqual({ name: 'from-sha', sha: developSha });
    expect(errorOf((await post(app, s.owner, `/repositories/${id}/branches`, { name: 'y', from: { sha: sha('missing') } })).body).details).toEqual({ reason: 'branch_not_found' });
    expect(errorOf((await post(app, s.owner, `/repositories/${id}/branches`, { name: 'y', from: { branch: 'nope' } })).body).details).toEqual({ reason: 'branch_not_found' });
    for (const name of ['-x', 'a b', 'task/x', 'x.lock']) expect((await post(app, s.owner, `/repositories/${id}/branches`, { name, from: { branch: 'main' } })).statusCode, name).toBe(400);
    const viewer = await createMemberSession(app, s.owner.organizationId, 'VIEWER');
    expect((await post(app, viewer, `/repositories/${id}/branches`, { name: 'v', from: { branch: 'main' } })).statusCode).toBe(403);
    await testPrisma.repository.update({ where: { id }, data: { status: 'provisioning' } });
    expect(errorOf((await post(app, s.owner, `/repositories/${id}/branches`, { name: 'z', from: { branch: 'main' } })).body).details).toEqual({ reason: 'repository_updating' });
    expect(s.repo.branches.has('z')).toBe(false);
  });
});

describe('PUT /repositories/:id/target-branch (REQ-23, AC-28)', () => {
  it('refuses while busy, unchanged, missing, protected or failed, and changes nothing', async () => {
    const s = await setup('retarget-refusals');
    const id = await linkedReady(s);
    s.repo.branches.set('theirs', { sha: sha('theirs'), protected: true, checks: ['ci'] });
    const reasonOf = async (branch: string) => {
      const response = await put(app, s.owner, `/repositories/${id}/target-branch`, { branch });
      return [response.statusCode, errorOf(response.body).details];
    };
    expect(await reasonOf('develop')).toEqual([409, { reason: 'target_branch_unchanged' }]);
    expect(await reasonOf('nope')).toEqual([404, { reason: 'branch_not_found' }]);
    expect(await reasonOf('theirs')).toEqual([409, { reason: 'target_branch_protected' }]);
    expect(s.repo.branches.get('theirs')).toMatchObject({ protected: true, checks: ['ci'] });
    // A running coding run.
    const { runId } = await startCoding(app, s.owner, s.project.id);
    expect(await reasonOf('main')).toEqual([409, { reason: 'target_branch_busy', blockedReason: 'run_in_progress' }]);
    expect((await get(app, s.owner, `/repositories/${id}`)).json()).toMatchObject({ targetChangeBlockedReason: 'run_in_progress' });
    await testPrisma.agentRun.update({ where: { id: runId }, data: { status: 'succeeded' } });
    // An open agent pull request (Review Focus 5).
    const pr = await openPullRequest(s, id);
    expect(await reasonOf('main')).toEqual([409, { reason: 'target_branch_busy', blockedReason: 'open_pull_request' }]);
    // REQ-40: the pull request detail falls back to the target branch when no base branch was recorded.
    expect(pullRequestDetailSchema.parse((await get(app, s.owner, `/pull-requests/${pr.id}`)).json())).toMatchObject({ baseBranch: 'develop', repository: { origin: 'linked', targetBranch: 'develop' } });
    await testPrisma.pullRequest.update({ where: { id: pr.id }, data: { status: 'merged', mergedAt: new Date(), mergedSha: sha('m'), baseBranch: 'develop' } });
    // A failed link.
    await testPrisma.repository.update({ where: { id }, data: { status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'no_package_json' } });
    expect(await reasonOf('main')).toEqual([409, { reason: 'link_failed' }]);
    const row = await testPrisma.repository.findUniqueOrThrow({ where: { id } });
    expect(row).toMatchObject({ targetBranch: 'develop', pendingTargetBranch: null });
    expect(await testPrisma.job.count({ where: { projectId: s.project.id, kind: 'repository', status: 'queued' } })).toBe(0);
    expect(await testPrisma.auditLog.count({ where: { action: 'repository.target_branch_changed', targetId: id } })).toBe(0);
  });

  it('asks the worker to switch when idle: provisioning, pending branch, a retarget job and an audit row', async () => {
    const s = await setup('retarget');
    const id = await linkedReady(s);
    expect((await get(app, s.owner, `/repositories/${id}`)).json()).toMatchObject({ targetChangeBlockedReason: null });
    const viewer = await createMemberSession(app, s.owner.organizationId, 'VIEWER');
    expect((await put(app, viewer, `/repositories/${id}/target-branch`, { branch: 'main' })).statusCode).toBe(403);
    const response = await put(app, s.owner, `/repositories/${id}/target-branch`, { branch: 'main' });
    expect(response.statusCode, response.body).toBe(202);
    expect(repositorySummarySchema.parse(response.json())).toMatchObject({ status: 'provisioning', targetBranch: 'develop', pendingTargetBranch: 'main' });
    const job = await testPrisma.job.findFirstOrThrow({ where: { projectId: s.project.id, kind: 'repository', status: 'queued' } });
    expect(repositoryJobPayloadSchema.parse(job.payload)).toEqual({ repositoryId: id, operation: 'retarget', branch: 'main' });
    expect((await testPrisma.auditLog.findFirstOrThrow({ where: { action: 'repository.target_branch_changed', targetId: id } })).metadata).toEqual({ projectId: s.project.id, from: 'develop', to: 'main' });
    const again = await put(app, s.owner, `/repositories/${id}/target-branch`, { branch: 'aico/other' });
    expect(errorOf(again.body).details).toEqual({ reason: 'repository_updating' });
  });

  it('refuses a created GitHub repository whose provisioning failed (it is set up again by its next run)', async () => {
    const s = await setup('retarget-created-failed');
    const created = await testPrisma.repository.create({
      data: {
        organizationId: s.owner.organizationId,
        projectId: s.project.id,
        provider: 'github',
        origin: 'created',
        status: 'failed',
        failureDetail: 'provider_unavailable',
        githubOwner: s.login,
        name: 'app',
        templateVersion: 4,
      },
    });
    const response = await put(app, s.owner, `/repositories/${created.id}/target-branch`, { branch: 'develop' });
    expect(response.statusCode).toBe(409);
    expect(errorOf(response.body).details).toEqual({ reason: 'repository_updating' });
    expect(await testPrisma.job.count({ where: { projectId: s.project.id, kind: 'repository' } })).toBe(0);
    expect((await get(app, s.owner, `/repositories/${created.id}`)).json()).toMatchObject({ targetChangeBlockedReason: 'updating' });
  });

  it('refuses a repository whose GitHub owner has no connection in this organization', async () => {
    const s = await setup('retarget-owner');
    const id = await linkedReady(s);
    await del(app, s.owner, '/github/connection');
    const response = await put(app, s.owner, `/repositories/${id}/target-branch`, { branch: 'main' });
    expect(response.statusCode).toBe(409);
    expect(errorOf(response.body)).toMatchObject({ code: 'GITHUB_NOT_CONNECTED', details: { githubOwner: s.login } });
    expect(errorOf((await get(app, s.owner, `/repositories/${id}/branches`)).body).code).toBe('GITHUB_NOT_CONNECTED');
  });
});

describe('linked repositories in the pipeline views (REQ-31, REQ-33, AC-37, AC-39)', () => {
  it('a linked pull request without a lint script shows lint skipped (script_missing); manual release creation is refused', async () => {
    const s = await setup('linked-gates');
    const id = await linkedReady(s);
    await testPrisma.repository.update({ where: { id }, data: { checkCapabilities: { lint: false, smoke: false } } });
    const pr = await openPullRequest(s, id);
    await testPrisma.pullRequest.update({ where: { id: pr.id }, data: { gatePolicy: { v: 1, lint: true, audit: true, securityReview: false, qaReview: false, blockSeverity: 'high', maxRemediationRounds: 0 } } });
    const detail = pullRequestDetailSchema.parse((await get(app, s.owner, `/pull-requests/${pr.id}`)).json());
    expect(detail.gates.find((g) => g.gate === 'lint')).toMatchObject({ required: false, status: 'skipped', skipReason: 'script_missing' });
    await testPrisma.repository.update({ where: { id }, data: { checkCapabilities: { lint: true, smoke: false } } });
    const withLint = pullRequestDetailSchema.parse((await get(app, s.owner, `/pull-requests/${pr.id}`)).json());
    expect(withLint.gates.find((g) => g.gate === 'lint')).toMatchObject({ required: true, status: 'pending' });
    // C-20, A-4: releases need a repository created from the template.
    await testPrisma.organization.update({ where: { id: s.owner.organizationId }, data: { releasePolicy: { ...DEFAULT_RELEASE_POLICY, enabled: true } } });
    const refused = await post(app, s.owner, `/projects/${s.project.id}/releases`);
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused.body)).toMatchObject({ code: 'CONFLICT', details: { reason: 'linked_repository' } });
    expect(await testPrisma.task.count({ where: { projectId: s.project.id, kind: 'release' } })).toBe(0);
  });
});

describe('GitHub branch pages: fan-out, cache and budget (F1); strict platform protection (S2); ids (S3)', () => {
  it('reads protection for protected branches only, 5 at once, caches the page 30 s, invalidates on create, and charges every call', async () => {
    const s = await setup('branch-fanout');
    const id = await linkedReady(s);
    for (const branch of s.repo.branches.values()) branch.protected = true;
    for (let i = 0; i < 29; i++) s.repo.branches.set(`p-${String(i).padStart(2, '0')}`, { sha: sha(`p-${i}`), protected: true, checks: null });
    fake.delayMs = 5;
    fake.maxInFlight = 0;
    const repoCalls = () => fake.calls.filter((c) => c.path.includes(`/repos/${s.login}/app/`) || c.path === `/repositories/${s.repo.id}`).length;
    const list = () => get(app, s.owner, `/repositories/${id}/branches`);
    try {
      let before = repoCalls();
      const first = repositoryGitHubBranchListResponseSchema.parse((await list()).json());
      expect(first.items).toHaveLength(30);
      expect(first.items.every((b) => b.protected && b.protection === 'other')).toBe(true);
      // The repository lookup, the branch list and one protection read per protected branch, at most 5 at once.
      expect(repoCalls() - before).toBe(32);
      expect(fake.maxInFlight).toBeLessThanOrEqual(5);
      before = repoCalls();
      const second = repositoryGitHubBranchListResponseSchema.parse((await list()).json());
      expect(second.items).toEqual(first.items);
      expect(repoCalls() - before).toBeLessThanOrEqual(2);
      // A created branch shows at once: the cached pages of this repository are dropped.
      expect((await post(app, s.owner, `/repositories/${id}/branches`, { name: 'q-new', from: { branch: 'main' } })).statusCode).toBe(201);
      before = repoCalls();
      await list();
      expect(repoCalls() - before).toBe(32);
      // Each GitHub call counts against the organization's 120 proxied reads a minute: 32 + 1 + 32 + 32, then refused.
      expect((await post(app, s.owner, `/repositories/${id}/branches`, { name: 'q-new-2', from: { branch: 'main' } })).statusCode).toBe(201);
      expect((await list()).statusCode).toBe(200);
      expect((await post(app, s.owner, `/repositories/${id}/branches`, { name: 'q-new-3', from: { branch: 'main' } })).statusCode).toBe(201);
      const refused = await list();
      expect(refused.statusCode).toBe(429);
      expect(errorOf(refused.body).details).toMatchObject({ reason: 'github_proxy_limit' });
    } finally {
      fake.delayMs = 0;
    }
  });

  it('protection with aico/checks plus rules beyond the platform\'s is the user\'s: listed as other, refused as a target', async () => {
    const s = await setup('strict-protection');
    const id = await linkedReady(s);
    s.repo.branches.set('strict', { sha: sha('strict'), protected: true, checks: ['aico/checks'], extra: { required_pull_request_reviews: { required_approving_review_count: 1 } } });
    s.repo.branches.set('ours', { sha: sha('ours'), protected: true, checks: ['aico/checks'] });
    const page = repositoryGitHubBranchListResponseSchema.parse((await get(app, s.owner, `/repositories/${id}/branches`)).json());
    expect(page.items.find((b) => b.name === 'strict')?.protection).toBe('other');
    expect(page.items.find((b) => b.name === 'ours')?.protection).toBe('platform');
    const refused = await put(app, s.owner, `/repositories/${id}/target-branch`, { branch: 'strict' });
    expect(refused.statusCode).toBe(409);
    expect(errorOf(refused.body).details).toEqual({ reason: 'target_branch_protected' });
    expect((await put(app, s.owner, `/repositories/${id}/target-branch`, { branch: 'ours' })).statusCode).toBe(202);
  });

  it('refuses GitHub repository ids beyond BIGINT with 400 (S3)', async () => {
    const s = await setup('bigint-id');
    expect((await get(app, s.owner, '/github/repositories/9999999999999999999/branches')).statusCode).toBe(400);
    const linked = await link(s.owner, s.project.id, { githubRepositoryId: '9999999999999999999', targetBranch: { existing: 'main' } });
    expect(linked.statusCode).toBe(400);
    expect(errorOf(linked.body).code).toBe('VALIDATION_FAILED');
  });
});

describe('target branch and GitHub causes in board, run and approval views (contract additions)', () => {
  it('board pull requests carry baseBranch; runs carry incompatibleReason and connectionStatusDetail with their failure', async () => {
    const s = await setup('views');
    const id = await linkedReady(s);
    const pr = await openPullRequest(s, id);
    // A pull request without a recorded base branch reads as the repository's target (F4).
    const board = taskListResponseSchema.parse((await get(app, s.owner, `/tasks?projectId=${s.project.id}`)).json());
    expect(board.items.find((t) => t.id === pr.taskId)?.latestPullRequest).toMatchObject({ id: pr.id, baseBranch: 'develop' });
    await testPrisma.pullRequest.update({ where: { id: pr.id }, data: { baseBranch: 'main' } });
    const recorded = taskListResponseSchema.parse((await get(app, s.owner, `/tasks?projectId=${s.project.id}`)).json());
    expect(recorded.items.find((t) => t.id === pr.taskId)?.latestPullRequest).toMatchObject({ baseBranch: 'main' });
    const failed = await startCoding(app, s.owner, s.project.id, 'succeeded');
    await testPrisma.agentRun.update({ where: { id: failed.runId }, data: { status: 'failed', failureDetail: 'link_incompatible', failureIncompatibleReason: 'not_npm' } });
    const invalid = await startCoding(app, s.owner, s.project.id, 'succeeded');
    await testPrisma.agentRun.update({ where: { id: invalid.runId }, data: { status: 'failed', failureDetail: 'github_connection_invalid', failureStatusDetail: 'permission_missing:contents' } });
    // The database keeps each cause with its own failure detail only.
    await expect(testPrisma.agentRun.update({ where: { id: invalid.runId }, data: { failureIncompatibleReason: 'not_npm' } })).rejects.toThrow();
    const runs = runListResponseSchema.parse((await get(app, s.owner, `/runs?projectId=${s.project.id}`)).json());
    expect(runs.items.find((r) => r.id === failed.runId)).toMatchObject({ failureDetail: 'link_incompatible', incompatibleReason: 'not_npm', connectionStatusDetail: null });
    expect(runs.items.find((r) => r.id === invalid.runId)).toMatchObject({ failureDetail: 'github_connection_invalid', incompatibleReason: null, connectionStatusDetail: 'permission_missing:contents' });
    const detail = projectDetailSchema.parse((await get(app, s.owner, `/projects/${s.project.id}`)).json());
    expect(detail.runs.find((r) => r.id === failed.runId)).toMatchObject({ incompatibleReason: 'not_npm' });
    expect(detail.runs.find((r) => r.id === invalid.runId)).toMatchObject({ connectionStatusDetail: 'permission_missing:contents' });
  });
});

describe('no database lock is held during a GitHub call (AC-58, REQ-58)', () => {
  /** Locks the organization and project rows in a fresh transaction and returns how long that waited. */
  async function lockWaitMs(organizationId: string, projectId: string): Promise<number> {
    const started = performance.now();
    await testPrisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR NO KEY UPDATE`;
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId}::uuid FOR NO KEY UPDATE`;
    });
    return performance.now() - started;
  }

  /** Starts `request`, waits until its delayed GitHub call is in flight, then measures a concurrent lock. */
  async function measure(fragment: string, request: () => Promise<{ statusCode: number }>, ids: { organizationId: string; projectId: string }) {
    const delayed = new Promise<void>((resolve) => {
      fake.onDelayed = resolve;
    });
    fake.delays.set(fragment, 5_000);
    try {
      const pending = request();
      await delayed;
      const waited = await lockWaitMs(ids.organizationId, ids.projectId);
      return { waited, response: await pending };
    } finally {
      fake.delays.delete(fragment);
      fake.onDelayed = null;
    }
  }

  it('link: a 5 s GitHub call holds no project or organization lock', async () => {
    const s = await setup('lock-link');
    const { waited, response } = await measure(`/repositories/${s.repo.id}`, () => link(s.owner, s.project.id, { githubRepositoryId: String(s.repo.id), targetBranch: { existing: 'develop' } }), {
      organizationId: s.owner.organizationId,
      projectId: s.project.id,
    });
    expect(waited).toBeLessThan(100);
    expect(response.statusCode).toBe(201);
  }, 20_000);

  it('set target branch: a 5 s GitHub call holds no project or organization lock', async () => {
    const s = await setup('lock-retarget');
    const id = await linkedReady(s);
    const { waited, response } = await measure('/branches/main', () => put(app, s.owner, `/repositories/${id}/target-branch`, { branch: 'main' }), {
      organizationId: s.owner.organizationId,
      projectId: s.project.id,
    });
    expect(waited).toBeLessThan(100);
    expect(response.statusCode).toBe(202);
  }, 20_000);
});
