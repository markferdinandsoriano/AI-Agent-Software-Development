import { existsSync } from 'node:fs';
import { mkdir, readdir } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import type { PrismaClient } from '@aico/database';
import {
  FakeSandboxRunner,
  limitSandboxConcurrency,
  PodmanSandboxRunner,
  preparePodman,
  type SandboxRunner,
  sweepManagedContainers,
} from '@aico/execution-sandbox';
import { type GitProvider, GitHubGitProvider, LocalGitProvider, removeWorkspace } from '@aico/git-provider';
import type { EngineeringOptions } from '@aico/orchestration';
import type { WorkerEnv } from './env.ts';

/** The repository root (src/ in development, dist/ when bundled: both two levels below apps/worker). */
const repoRoot = fileURLToPath(new URL('../../../', import.meta.url));
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function engineeringDirectories(env: Pick<WorkerEnv, 'WORKER_GIT_REPOS_DIR' | 'WORKER_WORKSPACE_DIR'>): { reposDir: string; workspaceRoot: string; templateDir: string } {
  return {
    reposDir: env.WORKER_GIT_REPOS_DIR ?? path.join(repoRoot, '.data', 'repos'),
    workspaceRoot: env.WORKER_WORKSPACE_DIR ?? path.join(repoRoot, '.data', 'workspaces'),
    // The template ships with the repository (the bundle does not copy it).
    templateDir: path.join(repoRoot, 'packages', 'git-provider', 'template'),
  };
}

export function createGitProvider(env: WorkerEnv, dirs: { reposDir: string; templateDir: string }): GitProvider {
  if (env.WORKER_GIT_PROVIDER === 'github') {
    // Env validation guarantees both; the token stays in the provider's private field.
    return new GitHubGitProvider({ token: env.GITHUB_TOKEN ?? '', owner: env.GITHUB_OWNER ?? '', templateDir: dirs.templateDir });
  }
  return new LocalGitProvider({ reposDir: dirs.reposDir, templateDir: dirs.templateDir });
}

/**
 * Worker start (REQ-13): the git provider, the sandbox (podman checked, its image pinned by digest) and the
 * directories. Throws with a clear message when anything is unavailable, so the worker never starts half-configured.
 */
export async function prepareEngineering(env: WorkerEnv): Promise<{ options: EngineeringOptions; sandboxImage: string | null }> {
  const dirs = engineeringDirectories(env);
  if (!existsSync(path.join(dirs.templateDir, 'package-lock.json'))) {
    throw new Error(`The project template is missing (${dirs.templateDir}).`);
  }
  await mkdir(dirs.workspaceRoot, { recursive: true, mode: 0o700 });
  if (env.WORKER_GIT_PROVIDER === 'local') await mkdir(dirs.reposDir, { recursive: true, mode: 0o700 });
  let sandbox: SandboxRunner;
  let sandboxImage: string | null = null;
  if (env.WORKER_SANDBOX_DRIVER === 'podman') {
    const prepared = await preparePodman({ image: env.WORKER_SANDBOX_IMAGE });
    sandboxImage = prepared.image;
    sandbox = new PodmanSandboxRunner({ image: prepared.image });
  } else {
    sandbox = new FakeSandboxRunner({ delayMs: env.WORKER_FAKE_SANDBOX_DELAY_MS, nodeEnv: env.NODE_ENV });
  }
  return {
    sandboxImage,
    options: {
      gitProvider: createGitProvider(env, dirs),
      sandbox: limitSandboxConcurrency(sandbox, env.WORKER_SANDBOX_CONCURRENCY),
      workspaceRoot: dirs.workspaceRoot,
      stepTimeoutMs: env.WORKER_SANDBOX_STEP_TIMEOUT_SECONDS * 1000,
      callTimeoutMs: env.WORKER_CODING_CALL_TIMEOUT_SECONDS * 1000,
    },
  };
}

async function runningRunIds(prisma: PrismaClient, ids: readonly string[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const rows = await prisma.agentRun.findMany({ where: { id: { in: [...ids] }, status: 'running' }, select: { id: true } });
  return new Set(rows.map((row) => row.id));
}

/**
 * Deletes leftover workspaces and git dirs (`ws/<runId>`, `git/<runId>`) whose run is not running (REQ-14, AC-20):
 * a crash or a hard exit can leave them. Returns the run ids removed.
 */
export async function sweepWorkspaces(prisma: PrismaClient, workspaceRoot: string): Promise<string[]> {
  const names = new Set<string>();
  for (const sub of ['ws', 'git']) {
    const entries = await readdir(path.join(workspaceRoot, sub)).catch(() => [] as string[]);
    for (const name of entries) if (UUID.test(name)) names.add(name);
  }
  const running = await runningRunIds(prisma, [...names]);
  const removed: string[] = [];
  for (const runId of names) {
    if (running.has(runId)) continue;
    await removeWorkspace(workspaceRoot, runId);
    removed.push(runId);
  }
  return removed;
}

/** Kills and removes managed containers whose run is not running (startup and shutdown, AC-20). */
export function sweepContainers(prisma: PrismaClient): Promise<string[]> {
  return sweepManagedContainers({ isRunning: (ids) => runningRunIds(prisma, ids) });
}
