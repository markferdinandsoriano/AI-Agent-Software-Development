import { execFile, spawn } from 'node:child_process';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';
import { CappedLog, DEFAULT_LOG_CAP_BYTES } from './log.ts';
import {
  AUDIT_COMMAND,
  AUDIT_REPORT_MAX_BYTES,
  type AuditRunRequest,
  type AuditRunResult,
  SandboxError,
  type SandboxRunner,
  type SandboxRunRequest,
  type SandboxRunResult,
  type RuntimeInstallRequest,
  RUNTIME_INSTALL_COMMAND,
  type SandboxStep,
  STEP_COMMANDS,
} from './types.ts';

const execFileAsync = promisify(execFile);

/** The label every container this package starts carries; the startup sweep removes leftovers by it. */
export const MANAGED_LABEL = 'aico.managed';
export const RUN_LABEL = 'aico.run';
/** Which worker installation started a container (S-L2): sweeps only ever touch containers with their own instance id. */
export const INSTANCE_LABEL = 'aico.instance';
/** The unprivileged user the steps run as (the node image's `node` user); the host user maps to it (keep-id). */
export const CONTAINER_UID = 1000;

export interface PodmanLimits {
  memory: string;
  cpus: string;
  pidsLimit: number;
  tmpfsSize: string;
  /** RLIMIT_FSIZE: the largest file a step may write (S-M1). */
  maxFileBytes: number;
  /** RLIMIT_NOFILE (soft and hard). */
  openFiles: number;
}

export const DEFAULT_MAX_FILE_BYTES = 512 * 1024 * 1024;
export const DEFAULT_MAX_WORKSPACE_BYTES = 2 * 1024 * 1024 * 1024;

export const DEFAULT_PODMAN_LIMITS: PodmanLimits = {
  memory: '1g',
  cpus: '2',
  pidsLimit: 512,
  tmpfsSize: '512m',
  maxFileBytes: DEFAULT_MAX_FILE_BYTES,
  openFiles: 4096,
};

/** Where the container's npm cache comes from (P1): a host directory, read-only once it is warm. */
export interface NpmCacheMount {
  hostDir: string;
  readOnly: boolean;
}

const INSTANCE_ID_PATTERN = /^[0-9a-f]{8,64}$/;

/** The runId is a uuid (it names the container); anything else is refused before podman sees it. */
const RUN_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The exact `podman run` argv for one step (ADR 0010): no shell, no host environment, no credentials. Build and test
 * have no network at all; install keeps the default network (the npm registry) but runs no package scripts.
 */
export function buildPodmanArgs(input: {
  step: SandboxStep;
  workspaceDir: string;
  runId: string;
  containerName: string;
  image: string;
  timeoutSeconds: number;
  limits?: PodmanLimits;
  /** Labels the container with this worker installation's id (S-L2). */
  instanceId?: string;
  npmCache?: NpmCacheMount;
}): string[] {
  if (!RUN_ID_PATTERN.test(input.runId)) throw new SandboxError('The run id must be a lowercase uuid.');
  for (const dir of [input.workspaceDir, input.npmCache?.hostDir]) {
    if (dir !== undefined && (!path.isAbsolute(dir) || dir.includes(':') || dir.includes(','))) {
      throw new SandboxError('The workspace must be an absolute path without ":" or ",".');
    }
  }
  if (input.instanceId !== undefined && !INSTANCE_ID_PATTERN.test(input.instanceId)) throw new SandboxError('The instance id must be hex.');
  const limits = input.limits ?? DEFAULT_PODMAN_LIMITS;
  const cache = input.npmCache
    ? [
        '-v',
        `${input.npmCache.hostDir}:/npm-cache:${input.npmCache.readOnly ? 'ro' : 'rw'},nosuid,nodev,noexec`,
        '-e',
        'npm_config_cache=/npm-cache',
        '-e',
        'npm_config_logs_dir=/tmp/npm-logs',
        ...(input.npmCache.readOnly ? ['-e', 'npm_config_prefer_offline=true'] : []),
      ]
    : ['-e', 'npm_config_cache=/tmp/.npm'];
  return [
    'run',
    '--rm',
    '--name',
    input.containerName,
    '--label',
    `${MANAGED_LABEL}=1`,
    '--label',
    `${RUN_LABEL}=${input.runId}`,
    ...(input.instanceId ? ['--label', `${INSTANCE_LABEL}=${input.instanceId}`] : []),
    '--read-only',
    '--tmpfs',
    `/tmp:rw,nosuid,nodev,size=${limits.tmpfsSize}`,
    '--user',
    `${CONTAINER_UID}:${CONTAINER_UID}`,
    // The host user maps to uid 1000 in the container, so files it writes (node_modules, dist) stay host-owned and
    // the worker deletes the workspace without privileges (ADR 0010 probe).
    `--userns=keep-id:uid=${CONTAINER_UID},gid=${CONTAINER_UID}`,
    '--cap-drop=all',
    '--security-opt',
    'no-new-privileges',
    `--memory=${limits.memory}`,
    `--memory-swap=${limits.memory}`,
    `--cpus=${limits.cpus}`,
    `--pids-limit=${limits.pidsLimit}`,
    '--ulimit',
    `fsize=${limits.maxFileBytes}:${limits.maxFileBytes}`,
    '--ulimit',
    `nofile=${limits.openFiles}:${limits.openFiles}`,
    ...(input.step === 'install' ? [] : ['--network=none']),
    '--timeout',
    String(input.timeoutSeconds),
    '--pull=never',
    '-v',
    `${input.workspaceDir}:/workspace:rw,nosuid,nodev`,
    '-w',
    '/workspace',
    '-e',
    'HOME=/tmp',
    ...cache,
    '-e',
    'npm_config_update_notifier=false',
    '-e',
    'CI=1',
    // Plain logs: no ANSI colour codes in stored check logs (QA-2).
    '-e',
    'NO_COLOR=1',
    '-e',
    'FORCE_COLOR=0',
    input.image,
    ...STEP_COMMANDS[input.step],
  ];
}

/**
 * The `podman run` argv of the dependency audit (Phase 5, ADR 0012): the default network (registry), every Phase 4
 * isolation flag, a read-only mount of the manifest-only scratch directory at /audit (never the workspace), and no
 * environment beyond HOME and npm's cache and log directories under /tmp. No credentials, no package scripts.
 */
export function buildAuditPodmanArgs(input: {
  manifestDir: string;
  runId: string;
  containerName: string;
  image: string;
  timeoutSeconds: number;
  limits?: PodmanLimits;
  instanceId?: string;
}): string[] {
  if (!RUN_ID_PATTERN.test(input.runId)) throw new SandboxError('The run id must be a lowercase uuid.');
  if (!path.isAbsolute(input.manifestDir) || input.manifestDir.includes(':') || input.manifestDir.includes(',')) {
    throw new SandboxError('The manifest directory must be an absolute path without ":" or ",".');
  }
  if (input.instanceId !== undefined && !INSTANCE_ID_PATTERN.test(input.instanceId)) throw new SandboxError('The instance id must be hex.');
  const limits = input.limits ?? DEFAULT_PODMAN_LIMITS;
  return [
    'run',
    '--rm',
    '--name',
    input.containerName,
    '--label',
    `${MANAGED_LABEL}=1`,
    '--label',
    `${RUN_LABEL}=${input.runId}`,
    ...(input.instanceId ? ['--label', `${INSTANCE_LABEL}=${input.instanceId}`] : []),
    '--read-only',
    '--tmpfs',
    `/tmp:rw,nosuid,nodev,size=${limits.tmpfsSize}`,
    '--user',
    `${CONTAINER_UID}:${CONTAINER_UID}`,
    `--userns=keep-id:uid=${CONTAINER_UID},gid=${CONTAINER_UID}`,
    '--cap-drop=all',
    '--security-opt',
    'no-new-privileges',
    `--memory=${limits.memory}`,
    `--memory-swap=${limits.memory}`,
    `--cpus=${limits.cpus}`,
    `--pids-limit=${limits.pidsLimit}`,
    '--ulimit',
    `fsize=${limits.maxFileBytes}:${limits.maxFileBytes}`,
    '--ulimit',
    `nofile=${limits.openFiles}:${limits.openFiles}`,
    '--timeout',
    String(input.timeoutSeconds),
    '--pull=never',
    '-v',
    `${input.manifestDir}:/audit:ro,nosuid,nodev,noexec`,
    '-w',
    '/audit',
    '-e',
    'HOME=/tmp',
    '-e',
    'npm_config_cache=/tmp/.npm',
    '-e',
    'npm_config_logs_dir=/tmp/npm-logs',
    '-e',
    'npm_config_update_notifier=false',
    '-e',
    'npm_config_ignore_scripts=true',
    '-e',
    'NO_COLOR=1',
    input.image,
    ...AUDIT_COMMAND,
  ];
}

export interface PodmanSandboxOptions {
  /** The image by digest (`resolvePodmanImage`). */
  image: string;
  podmanPath?: string;
  limits?: PodmanLimits;
  logCapBytes?: number;
  /** Extra seconds podman's own `--timeout` allows beyond the step deadline (backstop for the node-side kill). */
  timeoutBackstopSeconds?: number;
  /** Labels containers and scopes sweeps (S-L2). */
  instanceId?: string;
  /** A step is stopped (`error`) when the workspace grows past this (S-M1). Default 2 GiB. */
  maxWorkspaceBytes?: number;
  /** How often the workspace size is checked during a step. Default 5 s. */
  watchdogIntervalMs?: number;
  /**
   * Root of the shared npm caches, one directory per lockfile sha256 (P1). The first install of a lockfile warms its
   * cache (writable, serialized per lockfile); later installs mount it read-only with `prefer-offline`.
   */
  npmCacheRoot?: string;
}

/** Bytes used by a directory tree (`du -sb`); null when it cannot be measured. */
export async function directoryBytes(dir: string): Promise<number | null> {
  try {
    const { stdout } = await execFileAsync('du', ['-sb', dir], { timeout: 60_000, env: { PATH: process.env.PATH ?? '/usr/bin:/bin', LC_ALL: 'C' } });
    const bytes = Number(stdout.split(/\s/)[0]);
    return Number.isFinite(bytes) ? bytes : null;
  } catch {
    return null;
  }
}

const warming = new Map<string, Promise<unknown>>();

/** npm's network failures in the install step mean the registry was unreachable, not that the code is wrong. */
const NETWORK_FAILURE = /\b(ENOTFOUND|EAI_AGAIN|ECONNREFUSED|ECONNRESET|ETIMEDOUT|ENETUNREACH|network request .* failed)\b/i;

/** The `podman` driver: one rootless container per step, killed and removed on timeout or abort. */
export class PodmanSandboxRunner implements SandboxRunner {
  readonly name = 'podman' as const;
  private readonly podman: string;

  constructor(private readonly options: PodmanSandboxOptions) {
    this.podman = options.podmanPath ?? 'podman';
  }

  async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    const started = Date.now();
    const log = new CappedLog(this.options.logCapBytes ?? DEFAULT_LOG_CAP_BYTES);
    const result = stepResult(started, log);
    if (request.signal.aborted) return result('error', null, 'The step was stopped before it started.', true);
    const cacheDir = request.step === 'install' ? await this.npmCacheDir(request.workspaceDir) : null;
    let warm = cacheDir ? await isWarm(cacheDir) : false;
    if (cacheDir && !warm) {
      // Warm once per lockfile (P1): this install writes the cache; concurrent installs of the same lockfile wait, but
      // never past their own signal or step limit (CR-7).
      const pending = warming.get(cacheDir);
      if (pending) {
        const waited = await waitUntil(pending, request.signal, request.timeoutMs);
        if (waited === 'aborted') return result('error', null, 'The step was stopped while the package cache was being prepared.', true);
        if (waited === 'timeout') return result('error', null, 'The package cache was not ready within the step limit; the step did not run.');
        warm = await isWarm(cacheDir);
      } else {
        const warmup = this.runContainer(request, started, log, { hostDir: cacheDir, readOnly: false }).then(async (outcome) => {
          if (outcome.status === 'passed') await writeFile(path.join(cacheDir, WARM_MARKER), new Date().toISOString());
          return outcome;
        });
        warming.set(cacheDir, warmup);
        try {
          return await warmup;
        } finally {
          warming.delete(cacheDir);
        }
      }
    }
    const npmCache = cacheDir && warm ? { hostDir: cacheDir, readOnly: true } : undefined;
    const remaining = request.timeoutMs - (Date.now() - started);
    if (remaining <= 0) return result('error', null, 'The package cache was not ready within the step limit; the step did not run.');
    return this.runContainer({ ...request, timeoutMs: remaining }, started, log, npmCache);
  }

  /** `<npmCacheRoot>/<sha256 of package-lock.json>`, created (0700); null without a cache root or a lockfile. */
  private async npmCacheDir(workspaceDir: string): Promise<string | null> {
    if (!this.options.npmCacheRoot) return null;
    const lock = await readFile(path.join(workspaceDir, 'package-lock.json')).catch(() => null);
    if (!lock) return null;
    const dir = path.join(this.options.npmCacheRoot, createHash('sha256').update(lock).digest('hex'));
    await mkdir(dir, { recursive: true, mode: 0o700 });
    return dir;
  }

  /**
   * Phase 6 (REQ-31): the release image's runtime install, offline from the warm cache of its lockfile (mounted
   * read-only), with no network and no scripts. An unwarmed cache is an infrastructure error (the release's install step
   * warms it).
   */
  async runtimeInstall(request: RuntimeInstallRequest): Promise<SandboxRunResult> {
    const started = Date.now();
    const log = new CappedLog(this.options.logCapBytes ?? DEFAULT_LOG_CAP_BYTES);
    const result = stepResult(started, log);
    if (request.signal.aborted) return result('error', null, 'The step was stopped before it started.', true);
    const cacheDir = await this.npmCacheDir(request.appDir);
    if (!cacheDir || !(await isWarm(cacheDir))) return result('error', null, 'The package cache of this lockfile is not ready; the runtime install needs it offline.');
    return this.runContainer({ step: 'build', workspaceDir: request.appDir, runId: request.runId, signal: request.signal, timeoutMs: request.timeoutMs }, started, log, { hostDir: cacheDir, readOnly: true }, RUNTIME_INSTALL_COMMAND);
  }

  private runContainer(request: SandboxRunRequest, started: number, log: CappedLog, npmCache: NpmCacheMount | undefined, command?: readonly string[]): Promise<SandboxRunResult> {
    const result = stepResult(started, log);
    const containerName = `aico-${request.runId}-${command ? 'runtime' : request.step}-${randomBytes(4).toString('hex')}`;
    const built = buildPodmanArgs({
      step: request.step,
      workspaceDir: request.workspaceDir,
      runId: request.runId,
      containerName,
      image: this.options.image,
      timeoutSeconds: Math.ceil(request.timeoutMs / 1000) + (this.options.timeoutBackstopSeconds ?? 5),
      limits: this.options.limits,
      instanceId: this.options.instanceId,
      npmCache,
    });
    // The runtime install reuses the build step's isolation (no network) with its own command (Phase 6).
    const args = command ? [...built.slice(0, built.length - STEP_COMMANDS[request.step].length), ...command] : built;
    const commandText = (command ?? STEP_COMMANDS[request.step]).join(' ');
    const maxWorkspaceBytes = this.options.maxWorkspaceBytes ?? DEFAULT_MAX_WORKSPACE_BYTES;

    return new Promise<SandboxRunResult>((resolve) => {
      const child = spawn(this.podman, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: podmanEnvironment() });
      let stopped: 'timeout' | 'aborted' | 'disk' | null = null;
      let measuring = false;
      const watchdog = setInterval(() => {
        if (measuring || stopped) return;
        measuring = true;
        void directoryBytes(request.workspaceDir)
          .then((bytes) => {
            if (bytes !== null && bytes > maxWorkspaceBytes) stop('disk');
          })
          .finally(() => {
            measuring = false;
          });
      }, this.options.watchdogIntervalMs ?? 5_000);
      const stop = (reason: 'timeout' | 'aborted' | 'disk') => {
        if (stopped) return;
        stopped = reason;
        void this.killContainer(containerName);
      };
      const timer = setTimeout(() => stop('timeout'), request.timeoutMs);
      const onAbort = () => stop('aborted');
      request.signal.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => log.write(chunk));
      child.stderr.on('data', (chunk: Buffer) => log.write(chunk));
      let settled = false;
      const finish = (value: SandboxRunResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        clearInterval(watchdog);
        request.signal.removeEventListener('abort', onAbort);
        resolve(value);
      };
      child.on('error', (error: NodeJS.ErrnoException) => {
        finish(result('error', null, error.code === 'ENOENT' ? 'The container runtime (podman) was not found.' : 'The container runtime could not be started.'));
      });
      child.on('close', (code) => {
        // Make sure nothing is left even when podman itself was interrupted.
        if (stopped) void this.killContainer(containerName);
        if (stopped === 'aborted') return finish(result('error', null, `${commandText} was stopped (the run was cancelled or the worker stopped).`, true));
        if (stopped === 'timeout') return finish(result('timed_out', null, `${commandText} ran longer than ${Math.round(request.timeoutMs / 1000)} s and was stopped.`));
        if (stopped === 'disk') {
          return finish(result('error', null, `disk_limit: the workspace grew past ${maxWorkspaceBytes} bytes during ${commandText}; the step was stopped.`));
        }
        // podman's own exit codes: 125 (podman error), 126 (cannot invoke), 127 (command not found in the image).
        if (code === 125 || code === 126 || code === 127 || code === null) {
          return finish(result('error', code, `The sandbox could not run ${commandText} (podman exit ${code ?? 'signal'}).`));
        }
        if (code === 0) return finish(result('passed', 0, `${commandText} passed.`));
        if (request.step === 'install' && NETWORK_FAILURE.test(log.toBuffer().toString('utf8'))) {
          return finish(result('error', code, `${commandText} could not reach the package registry (exit ${code}).`));
        }
        return finish(result('failed', code, `${commandText} exited with code ${code}.`));
      });
    });
  }

  /** The dependency audit container (Phase 5): stdout (the JSON report) kept apart from the combined log. */
  audit(request: AuditRunRequest): Promise<AuditRunResult> {
    const started = Date.now();
    const log = new CappedLog(this.options.logCapBytes ?? DEFAULT_LOG_CAP_BYTES);
    const done = (status: AuditRunResult['status'], exitCode: number | null, summary: string, report: Buffer, aborted = false): AuditRunResult => ({
      status,
      report,
      log: log.toBuffer(),
      exitCode,
      durationMs: Date.now() - started,
      summary,
      aborted,
    });
    if (request.signal.aborted) return Promise.resolve(done('error', null, 'The audit was stopped before it started.', Buffer.alloc(0), true));
    const containerName = `aico-${request.runId}-audit-${randomBytes(4).toString('hex')}`;
    const args = buildAuditPodmanArgs({
      manifestDir: request.manifestDir,
      runId: request.runId,
      containerName,
      image: this.options.image,
      timeoutSeconds: Math.ceil(request.timeoutMs / 1000) + (this.options.timeoutBackstopSeconds ?? 5),
      limits: this.options.limits,
      instanceId: this.options.instanceId,
    });
    return new Promise<AuditRunResult>((resolve) => {
      const child = spawn(this.podman, args, { shell: false, stdio: ['ignore', 'pipe', 'pipe'], env: podmanEnvironment() });
      const out: Buffer[] = [];
      let outBytes = 0;
      let stopped: 'timeout' | 'aborted' | 'overflow' | null = null;
      const stop = (reason: 'timeout' | 'aborted' | 'overflow') => {
        if (stopped) return;
        stopped = reason;
        void this.killContainer(containerName);
      };
      const timer = setTimeout(() => stop('timeout'), request.timeoutMs);
      const onAbort = () => stop('aborted');
      request.signal.addEventListener('abort', onAbort, { once: true });
      child.stdout.on('data', (chunk: Buffer) => {
        log.write(chunk);
        outBytes += chunk.length;
        if (outBytes > AUDIT_REPORT_MAX_BYTES) return stop('overflow');
        out.push(chunk);
      });
      child.stderr.on('data', (chunk: Buffer) => log.write(chunk));
      let settled = false;
      const finish = (value: AuditRunResult) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        request.signal.removeEventListener('abort', onAbort);
        resolve(value);
      };
      child.on('error', () => finish(done('error', null, 'The container runtime could not be started.', Buffer.alloc(0))));
      child.on('close', (code) => {
        if (stopped) void this.killContainer(containerName);
        const report = Buffer.concat(out);
        if (stopped === 'aborted') return finish(done('error', null, 'The audit was stopped (the run was cancelled or the worker stopped).', Buffer.alloc(0), true));
        if (stopped === 'timeout') return finish(done('error', null, `npm audit ran longer than ${Math.round(request.timeoutMs / 1000)} s and was stopped.`, Buffer.alloc(0)));
        if (stopped === 'overflow') return finish(done('error', null, 'The npm audit report was too large.', Buffer.alloc(0)));
        // npm audit exits 1 when it found vulnerabilities; the report is on stdout either way.
        if ((code === 0 || code === 1) && report.length > 0) return finish(done('completed', code, `npm audit finished (exit ${code}).`, report));
        return finish(done('error', code, `npm audit could not complete (exit ${code ?? 'signal'}).`, report));
      });
    });
  }

  /** Kills this instance's containers of a run (only containers labelled with this instance's id, S-L2; QA-1). */
  async killRun(runId: string): Promise<void> {
    if (!this.options.instanceId) return;
    for (const container of await listManagedContainers(this.podman, this.options.instanceId)) {
      if (container.runId === runId) await this.killContainer(container.id);
    }
  }

  /** `podman kill`, then `rm -f`; errors are ignored (the container may already be gone). */
  async killContainer(name: string): Promise<void> {
    await execFileAsync(this.podman, ['kill', name], { env: podmanEnvironment() }).catch(() => undefined);
    await execFileAsync(this.podman, ['rm', '-f', '--ignore', name], { env: podmanEnvironment() }).catch(() => undefined);
  }
}

/** podman needs PATH, HOME and the XDG runtime dir (rootless); nothing else from the worker's environment. */
export function podmanEnvironment(source: Record<string, string | undefined> = process.env): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of ['PATH', 'HOME', 'USER', 'LANG', 'XDG_RUNTIME_DIR', 'XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'CONTAINERS_CONF', 'CONTAINERS_STORAGE_CONF']) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** `name:tag` → `name` (a registry port such as `host:5000/x` is kept). */
function repositoryOf(image: string): string {
  const at = image.indexOf('@');
  if (at >= 0) return image.slice(0, at);
  const slash = image.lastIndexOf('/');
  const colon = image.lastIndexOf(':');
  return colon > slash ? image.slice(0, colon) : image;
}

/**
 * Worker start (REQ-13): checks `podman --version`, pulls the image once if it is missing, and returns it pinned by
 * digest (`repo@sha256:…`), so every step of the worker's lifetime runs the same bytes. Throws a SandboxError with a
 * clear message when podman or the image is unavailable.
 */
export async function preparePodman(input: { image: string; podmanPath?: string }): Promise<{ version: string; image: string }> {
  const podman = input.podmanPath ?? 'podman';
  const env = podmanEnvironment();
  let version: string;
  try {
    version = (await execFileAsync(podman, ['--version'], { env, timeout: 30_000 })).stdout.trim();
  } catch (cause) {
    throw new SandboxError(`podman is not available (${podman} --version failed). Install rootless Podman or set WORKER_SANDBOX_DRIVER.`, { cause });
  }
  const inspect = async () =>
    (await execFileAsync(podman, ['image', 'inspect', '--format', '{{.Digest}}', input.image], { env, timeout: 60_000 })).stdout.trim();
  let digest: string;
  try {
    digest = await inspect();
  } catch {
    try {
      await execFileAsync(podman, ['pull', '--quiet', input.image], { env, timeout: 600_000 });
      digest = await inspect();
    } catch (cause) {
      throw new SandboxError(`The sandbox image ${input.image} is not available and could not be pulled.`, { cause });
    }
  }
  if (!/^sha256:[0-9a-f]{64}$/.test(digest)) throw new SandboxError(`Could not resolve the digest of ${input.image}.`);
  return { version, image: `${repositoryOf(input.image)}@${digest}` };
}

export interface ManagedContainer {
  id: string;
  name: string;
  runId: string | null;
}

/** Every container (running or not) carrying the managed label. */
export async function listManagedContainers(podmanPath = 'podman', instanceId?: string): Promise<ManagedContainer[]> {
  const filters = ['--filter', `label=${MANAGED_LABEL}=1`, ...(instanceId ? ['--filter', `label=${INSTANCE_LABEL}=${instanceId}`] : [])];
  const { stdout } = await execFileAsync(podmanPath, ['ps', '-a', ...filters, '--format', 'json'], {
    env: podmanEnvironment(),
    timeout: 60_000,
  });
  const rows = JSON.parse(stdout || '[]') as { Id: string; Names?: string[]; Labels?: Record<string, string> | null }[];
  return rows.map((row) => ({ id: row.Id, name: row.Names?.[0] ?? row.Id, runId: row.Labels?.[RUN_LABEL] ?? null }));
}

/**
 * Startup sweep (REQ-13, AC-20): kills and removes managed containers whose run is not running (`isRunning` asks the
 * database). Returns the names removed.
 */
export async function sweepManagedContainers(input: {
  podmanPath?: string;
  /** Only containers labelled with this worker installation's id are considered (S-L2); never those without it. */
  instanceId: string;
  isRunning: (runIds: string[]) => Promise<Set<string>>;
}): Promise<string[]> {
  const podman = input.podmanPath ?? 'podman';
  if (!INSTANCE_ID_PATTERN.test(input.instanceId)) throw new SandboxError('The instance id must be hex.');
  const containers = await listManagedContainers(podman, input.instanceId);
  if (containers.length === 0) return [];
  const running = await input.isRunning(containers.flatMap((c) => (c.runId && RUN_ID_PATTERN.test(c.runId) ? [c.runId] : [])));
  const runner = new PodmanSandboxRunner({ image: 'unused', podmanPath: podman });
  const removed: string[] = [];
  for (const container of containers) {
    if (container.runId && running.has(container.runId)) continue;
    await runner.killContainer(container.id);
    removed.push(container.name);
  }
  return removed;
}

const WARM_MARKER = '.aico-warm';

async function isWarm(cacheDir: string): Promise<boolean> {
  return stat(path.join(cacheDir, WARM_MARKER)).then(
    () => true,
    () => false,
  );
}

/** A step result builder for one step (its start time and log). */
function stepResult(started: number, log: CappedLog) {
  return (status: SandboxRunResult['status'], exitCode: number | null, summary: string, aborted = false): SandboxRunResult => ({
    status,
    exitCode,
    durationMs: Date.now() - started,
    log: log.toBuffer(),
    logTruncated: log.truncated,
    summary,
    aborted,
  });
}

/** Waits for `promise`, but no longer than `timeoutMs` and not past `signal`. */
async function waitUntil(promise: Promise<unknown>, signal: AbortSignal, timeoutMs: number): Promise<'done' | 'aborted' | 'timeout'> {
  if (signal.aborted) return 'aborted';
  let timer: NodeJS.Timeout | undefined;
  let onAbort: (() => void) | undefined;
  const outcome = await Promise.race([
    promise.then(
      () => 'done' as const,
      () => 'done' as const,
    ),
    new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), Math.max(0, timeoutMs));
    }),
    new Promise<'aborted'>((resolve) => {
      onAbort = () => resolve('aborted');
      signal.addEventListener('abort', onAbort, { once: true });
    }),
  ]);
  clearTimeout(timer);
  if (onAbort) signal.removeEventListener('abort', onAbort);
  return outcome;
}

/** Test hook: makes the next installs of `cacheDir` wait on `pending` as if another install were warming it. */
export function simulateCacheWarmup(cacheDir: string, pending: Promise<unknown>): () => void {
  warming.set(cacheDir, pending);
  return () => warming.delete(cacheDir);
}

/** A stable id for one worker installation (S-L2): a hash of its database and workspace root. */
export function sandboxInstanceId(parts: readonly string[]): string {
  return createHash('sha256').update(parts.join('\u0000')).digest('hex').slice(0, 16);
}
