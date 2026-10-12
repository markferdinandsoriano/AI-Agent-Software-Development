import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { checkLogStorageKey, uuidv7 } from '@aico/artifact-store';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { FakeSandboxRunner } from '@aico/execution-sandbox';
import { GitHubGitProvider, LocalGitProvider } from '@aico/git-provider';
import { createCompany, createProject, testArtifactStore, uniqueQueue } from '@aico/orchestration/testing';
import { ARTIFACT_GC_GRACE_MS, runArtifactsGc } from './artifacts-gc.ts';
import { codexIoMaxAgeMs, createGitProvider, engineeringDirectories, prepareEngineering, sandboxCapacityWarning, startLeftoverSweep, sweepCodexIo, sweepWorkspaces, workerInstanceId } from './engineering.ts';
import { loadWorkerEnv } from './env.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-worker-p4-'));
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});
const base = { DATABASE_URL: 'postgresql://localhost/x' };
const TOKEN = 'github_pat_NEVER_PRINT_ME';

function refusal(source: Record<string, string>): string {
  try {
    loadWorkerEnv({ ...base, ...source });
  } catch (error) {
    return (error as Error).message;
  }
  throw new Error('expected a refusal');
}

describe('Phase 4 worker configuration (AC-16, REQ-13, REQ-17, REQ-23)', () => {
  it('defaults: fake sandbox under test, podman otherwise; local provider; coding deadlines', () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' })).toMatchObject({
      WORKER_SANDBOX_DRIVER: 'fake',
      WORKER_SANDBOX_IMAGE: 'docker.io/library/node:24-alpine',
      WORKER_SANDBOX_CONCURRENCY: 2,
      WORKER_SANDBOX_STEP_TIMEOUT_SECONDS: 300,
      WORKER_GIT_PROVIDER: 'local',
      WORKER_CODING_RUN_TIMEOUT_SECONDS: 7200,
      WORKER_CODING_CALL_TIMEOUT_SECONDS: 900,
      WORKER_REVIEW_CALL_TIMEOUT_SECONDS: 600,
      WORKER_SANDBOX_MAX_FILE_BYTES: 512 * 1024 * 1024,
      WORKER_SANDBOX_MAX_WORKSPACE_BYTES: 2 * 1024 * 1024 * 1024,
    });
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'development' }).WORKER_SANDBOX_DRIVER).toBe('podman');
    // Phase 5 (REQ-52, AC-42): up to 14400 s.
    expect(loadWorkerEnv({ ...base, WORKER_CODING_RUN_TIMEOUT_SECONDS: '14400' }).WORKER_CODING_RUN_TIMEOUT_SECONDS).toBe(14400);
    expect(refusal({ WORKER_CODING_RUN_TIMEOUT_SECONDS: '14401' })).toMatch(/WORKER_CODING_RUN_TIMEOUT_SECONDS/);
    expect(refusal({ WORKER_REVIEW_CALL_TIMEOUT_SECONDS: '29' })).toMatch(/WORKER_REVIEW_CALL_TIMEOUT_SECONDS/);
    expect(refusal({ WORKER_REVIEW_CALL_TIMEOUT_SECONDS: '3601' })).toMatch(/WORKER_REVIEW_CALL_TIMEOUT_SECONDS/);
    expect(refusal({ WORKER_GIT_REPOS_DIR: 'relative/repos' })).toMatch(/absolute/);
  });

  it('refuses github without GITHUB_TOKEN and GITHUB_OWNER, and under NODE_ENV=test; never prints the token', () => {
    const missing = refusal({ NODE_ENV: 'development', WORKER_GIT_PROVIDER: 'github' });
    expect(missing).toMatch(/GITHUB_TOKEN/);
    expect(missing).toMatch(/GITHUB_OWNER/);
    const underTest = refusal({ NODE_ENV: 'test', WORKER_GIT_PROVIDER: 'github', GITHUB_TOKEN: TOKEN, GITHUB_OWNER: 'aico' });
    expect(underTest).toMatch(/refused under NODE_ENV=test/);
    expect(underTest).not.toContain(TOKEN);
    const ok = loadWorkerEnv({ ...base, NODE_ENV: 'development', WORKER_GIT_PROVIDER: 'github', GITHUB_TOKEN: TOKEN, GITHUB_OWNER: 'aico' });
    const provider = createGitProvider(ok, engineeringDirectories(ok));
    expect(provider).toBeInstanceOf(GitHubGitProvider);
    expect(JSON.stringify(provider)).not.toContain(TOKEN);
  });

  it('WORKER_GITHUB_PUBLIC_REPOSITORIES: false by default, only true or false, and creates public repositories when true (GH-1)', async () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test' }).WORKER_GITHUB_PUBLIC_REPOSITORIES).toBe(false);
    expect(loadWorkerEnv({ ...base, WORKER_GITHUB_PUBLIC_REPOSITORIES: 'true' }).WORKER_GITHUB_PUBLIC_REPOSITORIES).toBe(true);
    expect(loadWorkerEnv({ ...base, WORKER_GITHUB_PUBLIC_REPOSITORIES: 'false' }).WORKER_GITHUB_PUBLIC_REPOSITORIES).toBe(false);
    for (const invalid of ['yes', '1', 'TRUE', '']) expect(refusal({ WORKER_GITHUB_PUBLIC_REPOSITORIES: invalid })).toMatch(/WORKER_GITHUB_PUBLIC_REPOSITORIES/);

    // The visibility the provider asks GitHub for when it creates a project's repository.
    const createdVisibility = async (value: string | undefined): Promise<unknown> => {
      const bodies: unknown[] = [];
      vi.stubGlobal('fetch', async (url: string, init: { method: string; body?: string }) => {
        const json = (status: number, data: unknown) => ({ status, headers: { get: () => null }, json: async () => data });
        if (init.method === 'POST') {
          bodies.push(JSON.parse(init.body ?? 'null'));
          return json(422, {}); // Stop here: only the request matters.
        }
        return url.endsWith('/users/aico') ? json(200, { type: 'User' }) : json(404, {});
      });
      try {
        const env = loadWorkerEnv({
          ...base,
          NODE_ENV: 'development',
          WORKER_GIT_PROVIDER: 'github',
          GITHUB_TOKEN: TOKEN,
          GITHUB_OWNER: 'aico',
          ...(value === undefined ? {} : { WORKER_GITHUB_PUBLIC_REPOSITORIES: value }),
        });
        const provider = createGitProvider(env, engineeringDirectories(env));
        await expect(provider.ensureRepository({ projectId: randomUUID(), projectName: 'Briefs' })).rejects.toThrow();
      } finally {
        vi.unstubAllGlobals();
      }
      expect(bodies).toHaveLength(1);
      return (bodies[0] as { private?: unknown }).private;
    };
    expect(await createdVisibility(undefined)).toBe(true);
    expect(await createdVisibility('false')).toBe(true);
    expect(await createdVisibility('true')).toBe(false);
  });

  it('refuses the fake sandbox and the fake transport in production', () => {
    expect(refusal({ NODE_ENV: 'production', WORKER_SANDBOX_DRIVER: 'fake', WORKER_MODEL_TRANSPORT: 'claude-cli' })).toMatch(/WORKER_SANDBOX_DRIVER/);
    expect(refusal({ NODE_ENV: 'production', WORKER_SANDBOX_DRIVER: 'podman', WORKER_MODEL_TRANSPORT: 'fake' })).toMatch(/WORKER_MODEL_TRANSPORT/);
  });

  it('prepares engineering with the local provider and the fake sandbox, creating the directories', async () => {
    const root = path.join(scratch, randomUUID());
    const env = loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_GIT_REPOS_DIR: path.join(root, 'repos'), WORKER_WORKSPACE_DIR: path.join(root, 'work') });
    const { options, sandboxImage, registry } = await prepareEngineering(env, { prisma, logger: { warn: () => undefined } });
    expect(sandboxImage).toBeNull();
    // ADR 0020: providers are per organization; an organization without a connection gets the local provider.
    expect(options.gitProviders).toBe(registry);
    expect(await registry.forNewRepository(randomUUID())).toBeInstanceOf(LocalGitProvider);
    expect(options.sandbox.name).toBe('fake');
    expect(options).toMatchObject({ stepTimeoutMs: 300_000, callTimeoutMs: 900_000, workspaceRoot: path.join(root, 'work') });
    expect(existsSync(path.join(root, 'repos'))).toBe(true);
    expect(() => new FakeSandboxRunner({ nodeEnv: 'production' })).toThrow();
  });
});

describe('instance id and capacity (S-L2, P4)', () => {
  it('derives a stable hex instance id per database and workspace root', () => {
    const a = loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_WORKSPACE_DIR: '/w/a' });
    const b = loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_WORKSPACE_DIR: '/w/b' });
    expect(workerInstanceId(a)).toMatch(/^[0-9a-f]{16}$/);
    expect(workerInstanceId(a)).toBe(workerInstanceId({ ...a }));
    expect(workerInstanceId(a)).not.toBe(workerInstanceId(b));
  });

  it('warns when the sandbox concurrency exceeds the host’s memory or CPUs', () => {
    const host = { memoryBytes: 4 * 1024 ** 3, cpus: 4 };
    expect(sandboxCapacityWarning({ WORKER_SANDBOX_DRIVER: 'podman', WORKER_SANDBOX_CONCURRENCY: 2 }, host)).toBeNull();
    expect(sandboxCapacityWarning({ WORKER_SANDBOX_DRIVER: 'podman', WORKER_SANDBOX_CONCURRENCY: 3 }, host)).toMatch(/lower it/);
    expect(sandboxCapacityWarning({ WORKER_SANDBOX_DRIVER: 'fake', WORKER_SANDBOX_CONCURRENCY: 8 }, host)).toBeNull();
  });
});

describe('startup sweeps (AC-20)', () => {
  it('deletes workspaces and git dirs of runs that are not running, and keeps a running one', async () => {
    const root = path.join(scratch, randomUUID());
    const company = await createCompany(prisma);
    const { task, project } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: uniqueQueue('sweep') });
    const run = await prisma.agentRun.create({
      data: {
        organizationId: company.organizationId, projectId: project.id, taskId: task.id, agentId: company.ceo.id,
        agentConfigVersionId: company.ceo.currentConfigVersionId!, attempt: 1, status: 'running', idempotencyKey: `task:${task.id}`,
        traceId: 'a'.repeat(32), model: 'm', transport: 'fake',
      },
    });
    const stale = randomUUID();
    for (const id of [run.id, stale]) for (const sub of ['ws', 'git', 'rv']) mkdirSync(path.join(root, sub, id), { recursive: true });
    // Phase 5 (REQ-54): a review export alone is swept too.
    const reviewOnly = randomUUID();
    mkdirSync(path.join(root, 'rv', reviewOnly), { recursive: true });
    mkdirSync(path.join(root, 'ws', 'not-a-run'));
    expect((await sweepWorkspaces(prisma, root)).sort()).toEqual([stale, reviewOnly].sort());
    expect(existsSync(path.join(root, 'ws', run.id))).toBe(true);
    expect(existsSync(path.join(root, 'rv', run.id))).toBe(true);
    expect(existsSync(path.join(root, 'ws', stale)) || existsSync(path.join(root, 'git', stale)) || existsSync(path.join(root, 'rv', stale))).toBe(false);
    expect(existsSync(path.join(root, 'rv', reviewOnly))).toBe(false);
    expect(existsSync(path.join(root, 'ws', 'not-a-run'))).toBe(true);
  });
});

describe('Codex I/O leftovers (CR-6)', () => {
  it('removes crash-old aico-codex-io-* entries only: never a call in flight, another file, or a symlink target', async () => {
    const io = path.join(scratch, randomUUID());
    const outside = path.join(scratch, randomUUID());
    mkdirSync(outside, { recursive: true });
    writeFileSync(path.join(outside, 'keep.txt'), 'x');
    const old = new Date(Date.now() - 3 * 3_600_000);
    const make = (name: string, age: Date | null) => {
      mkdirSync(path.join(io, name, 'tmp'), { recursive: true });
      writeFileSync(path.join(io, name, 'last-message.json'), '{"model":"output"}');
      if (age) utimesSync(path.join(io, name), age, age);
    };
    make('aico-codex-io-crashed', old);
    make('aico-codex-io-inflight', null);
    make('something-else', old);
    symlinkSync(outside, path.join(io, 'aico-codex-io-link'));
    const link = path.join(io, 'aico-codex-io-link');
    const removed = await sweepCodexIo(io, 3_600_000);
    expect(removed).toEqual(['aico-codex-io-crashed']);
    expect(existsSync(path.join(io, 'aico-codex-io-inflight'))).toBe(true);
    expect(existsSync(path.join(io, 'something-else'))).toBe(true);
    // Two hours later the former in-flight directory and the link are leftovers too: the link goes, its target stays.
    expect((await sweepCodexIo(io, 3_600_000, Date.now() + 2 * 3_600_000)).sort()).toEqual(['aico-codex-io-inflight', 'aico-codex-io-link']);
    expect(existsSync(link)).toBe(false);
    expect(existsSync(path.join(outside, 'keep.txt'))).toBe(true);
    // A missing root is not an error.
    expect(await sweepCodexIo(path.join(scratch, randomUUID()), 1)).toEqual([]);
  });

  it('keeps entries for the longest run deadline plus 10 minutes', () => {
    const env = loadWorkerEnv({ DATABASE_URL: 'postgresql://localhost/x', NODE_ENV: 'test', WORKER_CODING_RUN_TIMEOUT_SECONDS: '7200' });
    expect(codexIoMaxAgeMs(env)).toBe(7200_000 + 600_000);
  });

  it('runs in the periodic sweep', async () => {
    const root = path.join(scratch, randomUUID());
    const io = path.join(scratch, randomUUID(), 'codex-io');
    mkdirSync(path.join(io, 'aico-codex-io-x'), { recursive: true });
    const old = new Date(Date.now() - 3 * 3_600_000);
    utimesSync(path.join(io, 'aico-codex-io-x'), old, old);
    const sweep = startLeftoverSweep({ prisma, workspaceRoot: root, instanceId: null, logger: { warn: () => undefined }, intervalMs: 20, codexIo: { dir: io, maxAgeMs: 3_600_000 } });
    const deadline = Date.now() + 10_000;
    while (existsSync(path.join(io, 'aico-codex-io-x')) && Date.now() < deadline) await new Promise((resolve) => setTimeout(resolve, 10));
    await sweep.stop();
    expect(existsSync(path.join(io, 'aico-codex-io-x'))).toBe(false);
  });
});

describe('periodic leftover sweep (QA-1)', () => {
  it('removes workspaces of runs that are no longer running while the worker runs, until stopped', async () => {
    const root = path.join(scratch, randomUUID());
    const stale = randomUUID();
    for (const sub of ['ws', 'git']) mkdirSync(path.join(root, sub, stale), { recursive: true });
    const warnings: string[] = [];
    const sweep = startLeftoverSweep({ prisma, workspaceRoot: root, instanceId: null, logger: { warn: (_data, message) => warnings.push(message) }, intervalMs: 20 });
    const deadline = Date.now() + 10_000;
    while ((existsSync(path.join(root, 'ws', stale)) || existsSync(path.join(root, 'git', stale))) && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    await sweep.stop();
    expect(existsSync(path.join(root, 'ws', stale)) || existsSync(path.join(root, 'git', stale))).toBe(false);
    expect(warnings).toContain('Removed leftovers of runs that are no longer running');
    // Stopped: a new leftover stays.
    const later = randomUUID();
    mkdirSync(path.join(root, 'ws', later), { recursive: true });
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(existsSync(path.join(root, 'ws', later))).toBe(true);
  });
});

describe('leftover sweep tick (R-4)', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('on its tick removes an abandoned run’s workspace and git dir and keeps a running run’s', async () => {
    const root = path.join(scratch, randomUUID());
    const company = await createCompany(prisma);
    const { task, project } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: uniqueQueue('tick') });
    const runData = (attempt: number, status: 'running' | 'failed') => ({
      organizationId: company.organizationId, projectId: project.id, taskId: task.id, agentId: company.ceo.id,
      agentConfigVersionId: company.ceo.currentConfigVersionId!, attempt, status, idempotencyKey: `task:${task.id}`,
      traceId: 'b'.repeat(32), model: 'm', transport: 'fake' as const,
      ...(status === 'failed' ? { finishedAt: new Date(), failureCategory: 'tool_error' as const, failureMessage: 'Lease expired.', retryable: true } : {}),
    });
    // A run another worker reaped (lease expired): its leftovers are on this worker's disk.
    const abandoned = await prisma.agentRun.create({ data: runData(1, 'failed') });
    const running = await prisma.agentRun.create({ data: runData(2, 'running') });
    for (const id of [abandoned.id, running.id]) for (const sub of ['ws', 'git']) mkdirSync(path.join(root, sub, id), { recursive: true });
    const leftovers = (id: string) => ['ws', 'git'].filter((sub) => existsSync(path.join(root, sub, id)));

    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    const warnings: string[] = [];
    const sweep = startLeftoverSweep({ prisma, workspaceRoot: root, instanceId: null, logger: { warn: (_data, message) => warnings.push(message) }, intervalMs: 50 });
    // Before the tick nothing is touched.
    await vi.advanceTimersByTimeAsync(49);
    expect(leftovers(abandoned.id)).toEqual(['ws', 'git']);
    // The tick starts a sweep; stop() waits for it to finish.
    await vi.advanceTimersByTimeAsync(1);
    await sweep.stop();
    expect(leftovers(abandoned.id)).toEqual([]);
    expect(leftovers(running.id)).toEqual(['ws', 'git']);
    expect(warnings).toEqual(['Removed leftovers of runs that are no longer running']);
  });
});

describe('artifacts:gc and check logs (A-14)', () => {
  it('treats CheckRun.logKey as referenced and sweeps an orphan log', async () => {
    const store = testArtifactStore();
    const organizationId = uuidv7();
    const projectId = uuidv7();
    const orphan = checkLogStorageKey({ organizationId, projectId, checkRunId: uuidv7() });
    await store.put(orphan, Buffer.from('log'));
    const referenced = checkLogStorageKey({ organizationId, projectId, checkRunId: uuidv7() });
    await store.put(referenced, Buffer.from('log'));
    const isReferencedSpy = {
      checkRun: { findMany: async () => [{ logKey: referenced }] },
      artifact: { findMany: async () => [] },
      pullRequestReview: { findMany: async () => [] },
      dependencyAudit: { findMany: async () => [] },
      releaseReview: { findMany: async () => [] },
      releaseReport: { findMany: async () => [] },
      release: { findMany: async () => [] },
      deployment: { findMany: async () => [] },
    };
    const result = await runArtifactsGc({ prisma: isReferencedSpy as never, store, apply: true, force: true, now: new Date(Date.now() + 2 * ARTIFACT_GC_GRACE_MS) });
    expect(result.deleted).toEqual([orphan]);
    expect(await store.exists(referenced)).toBe(true);
  });
});

describe('Phase 5 test-only knobs (REQ-73)', () => {
  it('accepts fake scenarios and the fake audit only with the fake drivers, never in production', () => {
    expect(loadWorkerEnv({ ...base, NODE_ENV: 'test', WORKER_FAKE_SCENARIOS: 'api:security_fixed_round1,web:exhaust', WORKER_FAKE_AUDIT: 'high' })).toMatchObject({
      WORKER_FAKE_SCENARIOS: 'api:security_fixed_round1,web:exhaust',
      WORKER_FAKE_AUDIT: 'high',
    });
    expect(refusal({ NODE_ENV: 'test', WORKER_FAKE_SCENARIOS: 'api:dance' })).toMatch(/Unknown fake scenario/);
    expect(refusal({ NODE_ENV: 'development', WORKER_FAKE_SCENARIOS: 'api:exhaust' })).toMatch(/WORKER_FAKE_SCENARIOS/);
    expect(refusal({ NODE_ENV: 'production', WORKER_MODEL_TRANSPORT: 'fake', WORKER_FAKE_SCENARIOS: 'api:exhaust' })).toMatch(/WORKER_FAKE_SCENARIOS/);
    expect(refusal({ NODE_ENV: 'development', WORKER_FAKE_AUDIT: 'error' })).toMatch(/WORKER_FAKE_AUDIT/);
  });
});
