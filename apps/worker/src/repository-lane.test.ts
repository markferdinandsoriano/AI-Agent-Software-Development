import { randomUUID } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient, type Prisma } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { encryptSecret, tokenLast4 } from '@aico/git-provider';
import { FakeGitHub, fakeSha, TEST_CREDENTIAL_KEY } from '@aico/git-provider/testing';
import { Orchestrator, RepositoryLane } from '@aico/orchestration';
import { createCompany, createProject, testArtifactStore, uniqueQueue } from '@aico/orchestration/testing';
import { FakeTransport } from '@aico/agent-runtime';
import { createLogger } from '@aico/observability';
import { REPOSITORY_JOB_MAX_ATTEMPTS, type RepositoryJobPayload } from '@aico/shared';
import { WorkerGitProviderRegistry } from './git-registry.ts';

/**
 * ADR 0018 repository lane end to end in the worker (C-3, C-29, REQ-18, REQ-24, REQ-35, REQ-36, AC-23, AC-29, AC-41,
 * AC-42): the real registry and GitHubGitProvider against the REST-only fake GitHub (the e2e path: no git transport),
 * on the real test database.
 */

const prisma = createPrismaClient(TEST_DATABASE_URL);
const logger = createLogger({ name: 'test', level: 'silent' });
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-repo-lane-'));
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});

const TOKEN = 'github_pat_LANE_TOKEN_NEVER_LOGGED_0123456789';

async function setup(options: { files?: Record<string, string>; targetBranch?: string; branches?: string[] } = {}) {
  const company = await createCompany(prisma);
  const queue = uniqueQueue('repo');
  const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: uniqueQueue('run') });
  const secret = encryptSecret(TOKEN, TEST_CREDENTIAL_KEY, company.organizationId);
  await prisma.gitHubConnection.create({
    data: {
      organizationId: company.organizationId,
      ownerLogin: 'Octo',
      ownerType: 'Organization',
      tokenCiphertext: secret.ciphertext,
      tokenIv: secret.iv,
      tokenTag: secret.tag,
      keyVersion: secret.keyVersion,
      tokenLast4: tokenLast4(TOKEN),
      verifiedAt: new Date(),
      connectedById: company.userId,
    },
  });
  const github = new FakeGitHub().token('octo', TOKEN);
  const remote = github.repository('Octo', 'app', {
    id: 4242 + Math.floor(Math.random() * 1_000_000),
    branches: ['aico/todo-app', 'feature/x', ...(options.branches ?? [])],
    ...(options.files ? { files: options.files } : {}),
  });
  const registry = new WorkerGitProviderRegistry({
    prisma,
    credentialKey: TEST_CREDENTIAL_KEY,
    reposDir: path.join(scratch, 'repos'),
    templateDir: path.join(scratch, 'template'),
    apiUrl: 'http://fake-github.test',
    testMode: true,
    fakeGitHub: true,
    privateRepositories: true,
    envGitHub: null,
    logger: { warn: () => undefined },
    fetch: github.fetch,
  });
  const lane = new RepositoryLane({ prisma, gitProviders: registry, logger, queue, workerId: 'lane-1', pollIntervalMs: 50 });
  const repository = await prisma.repository.create({
    data: {
      organizationId: company.organizationId,
      projectId: project.id,
      provider: 'github',
      origin: 'linked',
      status: 'provisioning',
      githubRepositoryId: BigInt(remote.id),
      githubOwner: 'Octo',
      name: 'app',
      defaultBranch: 'main',
      targetBranch: options.targetBranch ?? 'aico/todo-app',
      externalUrl: 'https://github.com/Octo/app',
      templateVersion: null,
    },
  });
  const enqueue = (payload: RepositoryJobPayload, db: Prisma.TransactionClient | typeof prisma = prisma) =>
    db.job.create({
      data: {
        organizationId: company.organizationId,
        queue,
        kind: 'repository',
        payload,
        projectId: project.id,
        idempotencyKey: `repository:${repository.id}:${payload.operation}:${randomUUID()}`,
        maxAttempts: REPOSITORY_JOB_MAX_ATTEMPTS,
      },
    });
  const reload = () => prisma.repository.findUniqueOrThrow({ where: { id: repository.id } });
  const ready = async () => {
    await enqueue({ repositoryId: repository.id, operation: 'link' });
    await lane.drain();
    expect((await reload()).status).toBe('ready');
  };
  return { ...company, project, queue, github, remote, registry, lane, repository, enqueue, reload, ready };
}

const npm = (scripts: Record<string, string>, extra: Record<string, string> = { 'package-lock.json': '{}' }) => ({ 'package.json': JSON.stringify({ name: 'app', scripts }), ...extra });

describe('link jobs (REQ-18, AC-23)', () => {
  it('checks compatibility at the target head, protects the target only, records capabilities and scripts, and goes ready', async () => {
    const s = await setup({ files: npm({ build: 'tsc', test: 'vitest run', lint: 'eslint .' }) });
    const job = await s.enqueue({ repositoryId: s.repository.id, operation: 'link' });
    expect(await s.lane.drain()).toBe(1);
    const row = await s.reload();
    expect(row).toMatchObject({
      status: 'ready',
      mainSha: s.remote.branches.get('aico/todo-app')?.sha,
      checkCapabilities: { lint: true, smoke: false },
      linkedScripts: { build: 'tsc', test: 'vitest run', lint: 'eslint .' },
      failureDetail: null,
      incompatibleReason: null,
    });
    expect(s.remote.branches.get('aico/todo-app')?.protection).toEqual(['aico/checks']);
    // The default branch (and every other branch) is left as it is.
    expect(s.remote.branches.get('main')?.protection).toBeNull();
    expect(s.github.callsTo('/branches/aico%2Ftodo-app/protection', 'PUT')).toHaveLength(1);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('done');
  });

  it('a repository renamed on GitHub after linking is found by id: name and URL are refreshed (Review Focus 2, AC-41)', async () => {
    const s = await setup();
    s.remote.name = 'app-renamed';
    await s.enqueue({ repositoryId: s.repository.id, operation: 'link' });
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({ status: 'ready', name: 'app-renamed', externalUrl: 'https://github.com/Octo/app-renamed' });
  });

  it('an incompatible repository fails link_incompatible with its reason (pnpm only → not_npm), nothing protected', async () => {
    const s = await setup({ files: { 'package.json': JSON.stringify({ scripts: { build: 'x', test: 'y' } }), 'pnpm-lock.yaml': '' } });
    const job = await s.enqueue({ repositoryId: s.repository.id, operation: 'link' });
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({ status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'not_npm' });
    expect(s.github.callsTo('/protection', 'PUT')).toHaveLength(0);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('done');
  });

  it('after a disconnect the link fails github_not_connected; a target deleted on GitHub fails target_branch_missing', async () => {
    const s = await setup();
    await prisma.gitHubConnection.delete({ where: { organizationId: s.organizationId } });
    await s.enqueue({ repositoryId: s.repository.id, operation: 'link' });
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({ status: 'failed', failureDetail: 'github_not_connected' });
    const t = await setup({ targetBranch: 'gone' });
    await t.enqueue({ repositoryId: t.repository.id, operation: 'link' });
    await t.lane.drain();
    expect(await t.reload()).toMatchObject({ status: 'failed', failureDetail: 'target_branch_missing' });
  });

  it('a revoked token fails the link github_connection_invalid and invalidates the connection', async () => {
    const s = await setup();
    s.github.revoke(TOKEN);
    await s.enqueue({ repositoryId: s.repository.id, operation: 'link' });
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({ status: 'failed', failureDetail: 'github_connection_invalid' });
    expect(await prisma.gitHubConnection.findUniqueOrThrow({ where: { organizationId: s.organizationId } })).toMatchObject({ status: 'invalid', statusDetail: 'token_rejected' });
  });

  it('dead-letters an unreadable payload, and skips a stale job', async () => {
    const s = await setup();
    const bad = await prisma.job.create({
      data: { organizationId: s.organizationId, queue: s.queue, kind: 'repository', payload: { repositoryId: 'nope', operation: 'link' }, projectId: s.project.id, idempotencyKey: randomUUID(), maxAttempts: 3 },
    });
    await s.lane.drain();
    expect((await prisma.job.findUniqueOrThrow({ where: { id: bad.id } })).status).toBe('dead');
    await s.ready();
    const stale = await s.enqueue({ repositoryId: s.repository.id, operation: 'link' });
    await s.lane.drain();
    expect((await prisma.job.findUniqueOrThrow({ where: { id: stale.id } })).status).toBe('done');
  });
});

describe('linked scripts and dead-lettered jobs (S5, F2)', () => {
  it('redacts a secret-looking value in a script before storing it (S5)', async () => {
    const secret = `ghp_${'A1b2C3d4'.repeat(4)}abcd`;
    const s = await setup({ files: npm({ build: 'tsc', test: 'vitest run', deploy: `curl -H "Authorization: token ${secret}" https://example.com` }) });
    await s.enqueue({ repositoryId: s.repository.id, operation: 'link' });
    await s.lane.drain();
    const row = await s.reload();
    expect(row.status).toBe('ready');
    const scripts = row.linkedScripts as Record<string, string>;
    expect(scripts.build).toBe('tsc');
    expect(scripts.deploy).toBeDefined();
    expect(scripts.deploy).not.toContain(secret);
    expect(JSON.stringify(row.linkedScripts)).not.toContain(secret.slice(4, 20));
  });

  it('an unreadable job still releases its repository: a retarget fails keeping the target, a link fails (F2)', async () => {
    const s = await setup();
    await s.ready();
    await prisma.repository.update({ where: { id: s.repository.id }, data: { status: 'provisioning', pendingTargetBranch: 'feature/x' } });
    // A retarget payload without its branch is unreadable.
    await prisma.job.create({
      data: { organizationId: s.organizationId, queue: s.queue, kind: 'repository', payload: { repositoryId: s.repository.id, operation: 'retarget' }, projectId: s.project.id, idempotencyKey: randomUUID(), maxAttempts: 3 },
    });
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({ status: 'ready', targetBranch: 'aico/todo-app', pendingTargetBranch: null, retargetFailureDetail: 'provider_unavailable', retargetFailedBranch: 'feature/x' });
    const t = await setup();
    await prisma.job.create({
      data: { organizationId: t.organizationId, queue: t.queue, kind: 'repository', payload: { repositoryId: t.repository.id, operation: 'check' }, projectId: t.project.id, idempotencyKey: randomUUID(), maxAttempts: 3 },
    });
    await t.lane.drain();
    expect(await t.reload()).toMatchObject({ status: 'failed', failureDetail: 'provider_unavailable' });
  });
});

describe('retarget jobs (REQ-24, AC-29, C-29)', () => {
  async function request(s: Awaited<ReturnType<typeof setup>>, branch: string) {
    await prisma.repository.update({ where: { id: s.repository.id }, data: { status: 'provisioning', pendingTargetBranch: branch } });
    return s.enqueue({ repositoryId: s.repository.id, operation: 'retarget', branch });
  }

  it('protects the new branch, records its head and switches; the old target keeps its protection', async () => {
    const s = await setup();
    await s.ready();
    await request(s, 'feature/x');
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({
      status: 'ready',
      targetBranch: 'feature/x',
      pendingTargetBranch: null,
      mainSha: s.remote.branches.get('feature/x')?.sha,
      retargetFailureDetail: null,
      retargetFailedBranch: null,
      retargetFailedAt: null,
      mergeLeaseToken: null,
    });
    expect(s.remote.branches.get('feature/x')?.protection).toEqual(['aico/checks']);
    expect(s.remote.branches.get('aico/todo-app')?.protection).toEqual(['aico/checks']);
  });

  it('a failure keeps the old target ready and records the detail, branch and time; the next success clears them', async () => {
    const s = await setup({ branches: ['release'] });
    await s.ready();
    // Protected by the user's own rules meanwhile (C-23): refused, nothing replaced.
    s.remote.branches.get('release')!.protection = ['ci/build'];
    await request(s, 'release');
    await s.lane.drain();
    const failed = await s.reload();
    expect(failed).toMatchObject({ status: 'ready', targetBranch: 'aico/todo-app', pendingTargetBranch: null, retargetFailureDetail: 'target_branch_protected', retargetFailedBranch: 'release' });
    expect(failed.retargetFailedAt).toBeInstanceOf(Date);
    expect(s.remote.branches.get('release')?.protection).toEqual(['ci/build']);
    // GitHub refusing protection (e.g. a private repository on GitHub Free).
    s.github.forbidden.set('/branches/feature%2Fx/protection', 'administration');
    await request(s, 'feature/x');
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({ status: 'ready', targetBranch: 'aico/todo-app', retargetFailureDetail: 'branch_protection_unavailable', retargetFailedBranch: 'feature/x' });
    s.github.forbidden.clear();
    await prisma.gitHubConnection.update({ where: { organizationId: s.organizationId }, data: { status: 'active', statusDetail: null } });
    await request(s, 'feature/x');
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({ status: 'ready', targetBranch: 'feature/x', retargetFailureDetail: null, retargetFailedBranch: null, retargetFailedAt: null });
  });

  it('re-checks busy under the merge lease: an agent pull request opened meanwhile fails target_branch_busy', async () => {
    const s = await setup();
    await s.ready();
    const task = await prisma.task.findFirstOrThrow({ where: { projectId: s.project.id } });
    const run = await prisma.agentRun.create({
      data: {
        organizationId: s.organizationId,
        projectId: s.project.id,
        taskId: task.id,
        agentId: s.ceo.id,
        agentConfigVersionId: (await prisma.agent.findUniqueOrThrow({ where: { id: s.ceo.id } })).currentConfigVersionId!,
        attempt: 1,
        idempotencyKey: randomUUID(),
        traceId: randomUUID().replace(/-/g, ''),
        model: 'm',
        transport: 'fake',
        status: 'succeeded',
      },
    });
    await request(s, 'feature/x');
    await prisma.pullRequest.create({
      data: {
        organizationId: s.organizationId,
        projectId: s.project.id,
        repositoryId: s.repository.id,
        taskId: task.id,
        runId: run.id,
        attempt: 1,
        number: 1,
        branch: 'task/api-1',
        title: 'API',
        headSha: fakeSha('head'),
        baseSha: fakeSha('base'),
        body: '',
        codeChange: {},
        diffStats: [],
      },
    });
    await s.lane.drain();
    expect(await s.reload()).toMatchObject({ status: 'ready', targetBranch: 'aico/todo-app', retargetFailureDetail: 'target_branch_busy', retargetFailedBranch: 'feature/x' });
    expect(s.remote.branches.get('feature/x')?.protection).toBeNull();
  });

  it('waits for a merge holding the repository lease (attempt refunded)', async () => {
    const s = await setup();
    await s.ready();
    const job = await request(s, 'feature/x');
    await prisma.repository.update({ where: { id: s.repository.id }, data: { mergeLeaseToken: randomUUID(), mergeLeaseExpiresAt: new Date(Date.now() + 60_000) } });
    await s.lane.drain(1);
    const waiting = await prisma.job.findUniqueOrThrow({ where: { id: job.id } });
    expect(waiting).toMatchObject({ status: 'queued', attempts: 0 });
    expect(waiting.runAfter.getTime()).toBeGreaterThan(Date.now());
    expect((await s.reload()).status).toBe('provisioning');
  });
});

describe('repository job leases (REQ-36, AC-42)', () => {
  it('the lane reaper retries an expired job, then applies the failure on the last attempt; the orchestrator reaper never touches it', async () => {
    const s = await setup();
    const job = await s.enqueue({ repositoryId: s.repository.id, operation: 'link' });
    // The orchestrator polling the same queue name reaps run jobs only.
    const orchestrator = new Orchestrator({ prisma, transport: new FakeTransport(), artifactStore: testArtifactStore(), logger, queue: s.queue, workerId: 'o' });
    await prisma.job.update({ where: { id: job.id }, data: { status: 'leased', leaseToken: randomUUID(), leaseExpiresAt: new Date(Date.now() - 1_000), attempts: 1 } });
    expect(await orchestrator.reapExpiredLeases()).toBe(0);
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('leased');
    expect(await s.lane.reapExpiredLeases()).toBe(1);
    expect(await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'queued' });
    await prisma.job.update({ where: { id: job.id }, data: { status: 'leased', leaseToken: randomUUID(), leaseExpiresAt: new Date(Date.now() - 1_000), attempts: REPOSITORY_JOB_MAX_ATTEMPTS } });
    expect(await s.lane.reapExpiredLeases()).toBe(1);
    expect(await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'dead' });
    expect(await s.reload()).toMatchObject({ status: 'failed', failureDetail: 'provider_unavailable' });
  });
});
