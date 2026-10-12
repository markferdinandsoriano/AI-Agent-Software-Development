import { existsSync } from 'node:fs';
import { availableParallelism, totalmem } from 'node:os';
import { lstat, mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { CODEX_IO_PREFIX } from '@aico/agent-runtime';
import type { PrismaClient } from '@aico/database';
import {
  CLEAN_AUDIT_REPORT,
  DEFAULT_PODMAN_LIMITS,
  type FakeAuditResponder,
  FakeSandboxRunner,
  limitSandboxConcurrency,
  PodmanSandboxRunner,
  preparePodman,
  sandboxInstanceId,
  type SandboxRunner,
  sweepManagedContainers,
} from '@aico/execution-sandbox';
import { type GitProvider, GitHubGitProvider, LocalGitProvider, parseCredentialKey, removeWorkspace, resolveGitHubApiUrl } from '@aico/git-provider';
import type { EngineeringOptions } from '@aico/orchestration';
import type { WorkerEnv } from './env.ts';
import { LANE_REQUEST_TIMEOUT_MS, PIPELINE_REQUEST_TIMEOUT_MS, WorkerGitProviderRegistry } from './git-registry.ts';

/** The repository root (src/ in development, dist/ when bundled: both two levels below apps/worker). */
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function engineeringDirectories(env: Pick<WorkerEnv, 'WORKER_GIT_REPOS_DIR' | 'WORKER_WORKSPACE_DIR' | 'WORKER_NPM_CACHE_DIR'>): {
  reposDir: string;
  workspaceRoot: string;
  npmCacheDir: string;
  templateDir: string;
} {
  return {
    reposDir: env.WORKER_GIT_REPOS_DIR ?? path.join(repoRoot, '.data', 'repos'),
    workspaceRoot: env.WORKER_WORKSPACE_DIR ?? path.join(repoRoot, '.data', 'workspaces'),
    npmCacheDir: env.WORKER_NPM_CACHE_DIR ?? path.join(repoRoot, '.data', 'npm-cache'),
    // The template ships with the repository (the bundle does not copy it).
    templateDir: path.join(repoRoot, 'packages', 'git-provider', 'template'),
  };
}

/** The deprecated process-wide provider (WORKER_GIT_PROVIDER): the env GitHub fallback, else local. */
export function createGitProvider(env: WorkerEnv, dirs: { reposDir: string; templateDir: string }): GitProvider {
  if (env.WORKER_GIT_PROVIDER === 'github') {
    // Env validation guarantees both; the token stays in the provider's private field.
    return new GitHubGitProvider({
      token: env.GITHUB_TOKEN ?? '',
      owner: env.GITHUB_OWNER ?? '',
      templateDir: dirs.templateDir,
      privateRepositories: !env.WORKER_GITHUB_PUBLIC_REPOSITORIES,
    });
  }
  return new LocalGitProvider({ reposDir: dirs.reposDir, templateDir: dirs.templateDir });
}

/**
 * This installation's id (S-L2): containers carry it and sweeps touch only containers that carry it, so two workers on
 * one host (another database or workspace root) never remove each other's containers.
 */
export function workerInstanceId(env: Pick<WorkerEnv, 'DATABASE_URL' | 'WORKER_WORKSPACE_DIR' | 'WORKER_GIT_REPOS_DIR' | 'WORKER_NPM_CACHE_DIR'>): string {
  return sandboxInstanceId([env.DATABASE_URL, engineeringDirectories(env).workspaceRoot]);
}

/** P4: a warning when the configured sandboxes could need more memory or CPUs than the host has. */
export function sandboxCapacityWarning(
  env: Pick<WorkerEnv, 'WORKER_SANDBOX_DRIVER' | 'WORKER_SANDBOX_CONCURRENCY'>,
  host: { memoryBytes: number; cpus: number } = { memoryBytes: totalmem(), cpus: availableParallelism() },
): string | null {
  if (env.WORKER_SANDBOX_DRIVER !== 'podman') return null;
  const memory = env.WORKER_SANDBOX_CONCURRENCY * 1024 * 1024 * 1024;
  const cpus = env.WORKER_SANDBOX_CONCURRENCY * 2;
  if (memory <= host.memoryBytes && cpus <= host.cpus) return null;
  return (
    `WORKER_SANDBOX_CONCURRENCY=${env.WORKER_SANDBOX_CONCURRENCY} allows ${memory / 1024 ** 3} GiB and ${cpus} CPUs of containers, ` +
    `but this host has ${(host.memoryBytes / 1024 ** 3).toFixed(1)} GiB and ${host.cpus} CPUs; lower it to avoid swapping and slow checks.`
  );
}

/** ADR 0020: the per-organization provider registry (connections, the deprecated env fallback, local). */
export function createGitProviderRegistry(
  env: WorkerEnv,
  input: { prisma: PrismaClient; logger: { warn: (data: Record<string, unknown>, message: string) => void }; fetch?: ConstructorParameters<typeof WorkerGitProviderRegistry>[0]['fetch'] },
  /** `pipeline`: runs (30 s per GitHub request; merges can be slow). `lane`: link and retarget jobs (10 s, F3). */
  purpose: 'pipeline' | 'lane' = 'pipeline',
): WorkerGitProviderRegistry {
  const dirs = engineeringDirectories(env);
  return new WorkerGitProviderRegistry({
    prisma: input.prisma,
    credentialKey: parseCredentialKey(env.GIT_CREDENTIALS_KEY, env.GIT_CREDENTIALS_KEY_VERSION),
    previousKey:
      env.GIT_CREDENTIALS_KEY_PREVIOUS && env.GIT_CREDENTIALS_KEY_PREVIOUS_VERSION ? parseCredentialKey(env.GIT_CREDENTIALS_KEY_PREVIOUS, env.GIT_CREDENTIALS_KEY_PREVIOUS_VERSION) : null,
    requestTimeoutMs: purpose === 'lane' ? LANE_REQUEST_TIMEOUT_MS : PIPELINE_REQUEST_TIMEOUT_MS,
    reposDir: dirs.reposDir,
    templateDir: dirs.templateDir,
    apiUrl: resolveGitHubApiUrl(env),
    testMode: env.NODE_ENV === 'test',
    fakeGitHub: env.NODE_ENV === 'test' && Boolean(env.GITHUB_API_URL),
    privateRepositories: !env.WORKER_GITHUB_PUBLIC_REPOSITORIES,
    envGitHub: env.WORKER_GIT_PROVIDER === 'github' && env.GITHUB_TOKEN && env.GITHUB_OWNER ? { token: env.GITHUB_TOKEN, owner: env.GITHUB_OWNER } : null,
    logger: input.logger,
    ...(input.fetch ? { fetch: input.fetch } : {}),
  });
}

/**
 * Worker start (REQ-13): the git providers, the sandbox (podman checked, its image pinned by digest) and the
 * directories. Throws with a clear message when anything is unavailable, so the worker never starts half-configured.
 */
export async function prepareEngineering(
  env: WorkerEnv,
  input: { prisma: PrismaClient; logger: { warn: (data: Record<string, unknown>, message: string) => void } },
): Promise<{ options: EngineeringOptions; sandboxImage: string | null; instanceId: string; registry: WorkerGitProviderRegistry }> {
  const dirs = engineeringDirectories(env);
  if (!existsSync(path.join(dirs.templateDir, 'package-lock.json'))) {
    throw new Error(`The project template is missing (${dirs.templateDir}).`);
  }
  await mkdir(dirs.workspaceRoot, { recursive: true, mode: 0o700 });
  // C-24: any organization without a connection uses the local provider, whatever WORKER_GIT_PROVIDER says.
  await mkdir(dirs.reposDir, { recursive: true, mode: 0o700 });
  const registry = createGitProviderRegistry(env, input);
  let sandbox: SandboxRunner;
  let sandboxImage: string | null = null;
  const instanceId = workerInstanceId(env);
  if (env.WORKER_SANDBOX_DRIVER === 'podman') {
    const prepared = await preparePodman({ image: env.WORKER_SANDBOX_IMAGE });
    sandboxImage = prepared.image;
    await mkdir(dirs.npmCacheDir, { recursive: true, mode: 0o700 });
    sandbox = new PodmanSandboxRunner({
      image: prepared.image,
      instanceId,
      maxWorkspaceBytes: env.WORKER_SANDBOX_MAX_WORKSPACE_BYTES,
      npmCacheRoot: dirs.npmCacheDir,
      limits: { ...DEFAULT_PODMAN_LIMITS, maxFileBytes: env.WORKER_SANDBOX_MAX_FILE_BYTES },
    });
  } else {
    sandbox = new FakeSandboxRunner({ delayMs: env.WORKER_FAKE_SANDBOX_DELAY_MS, nodeEnv: env.NODE_ENV, audit: fakeAudit(env.WORKER_FAKE_AUDIT) });
  }
  return {
    sandboxImage,
    instanceId,
    registry,
    options: {
      maxWorkspaceBytes: env.WORKER_SANDBOX_MAX_WORKSPACE_BYTES,
      gitProviders: registry,
      sandbox: limitSandboxConcurrency(sandbox, env.WORKER_SANDBOX_CONCURRENCY),
      workspaceRoot: dirs.workspaceRoot,
      stepTimeoutMs: env.WORKER_SANDBOX_STEP_TIMEOUT_SECONDS * 1000,
      callTimeoutMs: env.WORKER_CODING_CALL_TIMEOUT_SECONDS * 1000,
      reviewCallTimeoutMs: env.WORKER_REVIEW_CALL_TIMEOUT_SECONDS * 1000,
    },
  };
}

/** The fake sandbox's scripted audit (WORKER_FAKE_AUDIT, test-only): a clean report, one high advisory, or an error. */
export function fakeAudit(mode: WorkerEnv['WORKER_FAKE_AUDIT']): FakeAuditResponder {
  if (mode === 'error') return () => ({ status: 'error' });
  if (mode === 'clean') return () => ({ status: 'completed', report: CLEAN_AUDIT_REPORT });
  const report = JSON.stringify({
    auditReportVersion: 2,
    vulnerabilities: {
      'example-package': {
        name: 'example-package',
        severity: 'high',
        via: [{ source: 1000001, name: 'example-package', title: 'Example advisory (fake sandbox)', url: 'https://github.com/advisories/GHSA-fake-0001', severity: 'high', range: '<1.0.1' }],
        range: '<1.0.1',
        fixAvailable: false,
      },
    },
  });
  return () => ({ status: 'completed', report });
}

async function runningRunIds(prisma: PrismaClient, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.agentRun.findMany({ where: { id: { in: [...ids] }, status: 'running' }, select: { id: true } });
  return new Set(rows.map((row) => row.id));
}

/**
 * Deletes leftover workspaces, git dirs, review exports and image contexts (`ws/`, `git/`, `rv/` (Phase 5 REQ-54), `img/<runId>` (Phase 6))
 * whose run is not running (REQ-14, AC-20): a crash or a hard exit can leave them. Returns the run ids removed.
 */
export async function sweepWorkspaces(prisma: PrismaClient, workspaceRoot: string): Promise<string[]> {
  const names = new Set<string>();
  for (const sub of ['ws', 'git', 'rv', 'img']) {
    const entries = await readdir(path.join(workspaceRoot, sub)).catch(() => [] as string[]);
    for (const name of entries) if (UUID.test(name)) names.add(name);
  }
  const running = await runningRunIds(prisma, [...names]);
  const removed: string[] = [];
  for (const runId of names) {
    if (running.has(runId)) continue;
    await removeWorkspace(workspaceRoot, runId);
    // Phase 6: a release run's image context and smoke results.
    await rm(path.join(workspaceRoot, 'img', runId), { recursive: true, force: true }).catch(() => undefined);
    removed.push(runId);
  }
  return removed;
}

/**
 * CR-6: the longest a Codex call's I/O directory can legitimately live: no call outlives its run, so the longest run
 * deadline plus a 10-minute margin. An older `aico-codex-io-*` entry is a crash leftover.
 */
export function codexIoMaxAgeMs(
  env: Pick<WorkerEnv, 'WORKER_RUN_TIMEOUT_SECONDS' | 'WORKER_PLANNING_RUN_TIMEOUT_SECONDS' | 'WORKER_CODING_RUN_TIMEOUT_SECONDS' | 'WORKER_RELEASE_RUN_TIMEOUT_SECONDS'>,
): number {
  return Math.max(env.WORKER_RUN_TIMEOUT_SECONDS, env.WORKER_PLANNING_RUN_TIMEOUT_SECONDS, env.WORKER_CODING_RUN_TIMEOUT_SECONDS, env.WORKER_RELEASE_RUN_TIMEOUT_SECONDS) * 1000 + 10 * 60_000;
}

/**
 * CR-6: removes leftover per-call Codex I/O directories (output schema, last message holding model output, catalog,
 * TMPDIR) that a crash left under the I/O root. Only `aico-codex-io-*` entries older than `maxAgeMs` go: a call in flight
 * (this worker's or another worker's sharing the directory) is younger than any run deadline. Symlinks are removed, never
 * followed. Returns the names removed.
 */
export async function sweepCodexIo(ioRoot: string, maxAgeMs: number, now = Date.now()): Promise<string[]> {
  const entries = await readdir(ioRoot).catch(() => [] as string[]);
  const removed: string[] = [];
  for (const name of entries) {
    if (!name.startsWith(CODEX_IO_PREFIX)) continue;
    const target = path.join(ioRoot, name);
    const stats = await lstat(target).catch(() => null);
    if (!stats || now - stats.mtimeMs < maxAgeMs) continue;
    await rm(target, { recursive: true, force: true }).catch(() => undefined);
    removed.push(name);
  }
  return removed;
}

/** Kills and removes this instance's containers whose run is not running (startup and shutdown, AC-20, S-L2). */
export function sweepContainers(prisma: PrismaClient, instanceId: string): Promise<string[]> {
  return sweepManagedContainers({ instanceId, isRunning: (ids) => runningRunIds(prisma, ids) });
}

/** How often a running worker removes leftovers of runs that are no longer running (QA-1). */
export const LEFTOVER_SWEEP_INTERVAL_MS = 10 * 60_000;

/**
 * Periodic sweep (QA-1): every `intervalMs`, the workspaces and git dirs (and, with podman, this instance's containers)
 * of runs that are no longer running, e.g. runs another worker reaped after this one lost its lease. Errors are logged
 * and the next tick tries again. `stop()` cancels the timer and waits for a sweep in progress.
 */
export function startLeftoverSweep(input: {
  prisma: PrismaClient;
  workspaceRoot: string;
  /** Set with the podman driver: its containers are swept too. */
  instanceId: string | null;
  logger: { warn: (data: Record<string, unknown>, message: string) => void };
  intervalMs?: number;
  /** CR-6: the Codex I/O root and the age past which an entry is a crash leftover. */
  codexIo?: { dir: string; maxAgeMs: number };
}): { stop: () => Promise<void> } {
  let current: Promise<void> | null = null;
  const sweep = async () => {
    try {
      const containers = input.instanceId ? await sweepContainers(input.prisma, input.instanceId) : [];
      const workspaces = await sweepWorkspaces(input.prisma, input.workspaceRoot);
      const codexIo = input.codexIo ? await sweepCodexIo(input.codexIo.dir, input.codexIo.maxAgeMs) : [];
      if (containers.length + workspaces.length + codexIo.length > 0) {
        input.logger.warn({ containers: containers.length, workspaces: workspaces.length, codexIo: codexIo.length }, 'Removed leftovers of runs that are no longer running');
      }
    } catch (error) {
      input.logger.warn({ error: error instanceof Error ? error.message.slice(0, 300) : String(error).slice(0, 300) }, 'The leftover sweep failed');
    }
  };
  const timer = setInterval(() => {
    if (current) return;
    current = sweep().finally(() => {
      current = null;
    });
  }, input.intervalMs ?? LEFTOVER_SWEEP_INTERVAL_MS);
  timer.unref();
  return {
    stop: async () => {
      clearInterval(timer);
      await current;
    },
  };
}
