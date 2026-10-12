/**
 * The sandbox steps, in order (ADR 0010; `lint` from Phase 5, ADR 0012). Mirrors SANDBOX_STEPS in @aico/shared (this
 * package uses Node built-ins only). Only install has network.
 */
export const SANDBOX_STEPS = ['install', 'build', 'lint', 'test'] as const;
export type SandboxStep = (typeof SANDBOX_STEPS)[number];

/** Mirrors CHECK_RUN_STATUSES in @aico/shared (without `skipped`, which the orchestrator records without a container). */
export type SandboxStatus = 'passed' | 'failed' | 'timed_out' | 'error';

export interface SandboxRunRequest {
  step: SandboxStep;
  /** Absolute path of the task workspace; bind-mounted at /workspace and nothing else is. */
  workspaceDir: string;
  /** The AgentRun id: names and labels the container so a crashed run's containers can be found and removed. */
  runId: string;
  /** Aborting stops the step at once (the container is killed and removed). */
  signal: AbortSignal;
  timeoutMs: number;
  /** Steps of a run holding its repository's merge lease go first when sandboxes are scarce (P3). */
  priority?: 'high' | 'normal';
}

export interface SandboxRunResult {
  status: SandboxStatus;
  /** The step's exit code; null when it was killed (timeout, abort) or never started. */
  exitCode: number | null;
  durationMs: number;
  /** Combined stdout and stderr, capped (head and tail kept, a marker in between). Untrusted bytes. */
  log: Buffer;
  /** True when bytes were dropped from the middle of the log. */
  logTruncated: boolean;
  /** One short orchestrator-written line (no log content), e.g. "npm test exited with code 1". */
  summary: string;
  /** True when the step stopped because `signal` aborted (cancel or shutdown), not because it finished. */
  aborted: boolean;
}

/**
 * The dependency audit (Phase 5, ADR 0012): `npm audit --json --package-lock-only` in its own container with registry
 * network, a read-only mount of `manifestDir` (only the package.json files and package-lock.json, written by the
 * orchestrator from git), no workspace, no credentials, no package scripts.
 */
export interface AuditRunRequest {
  /** Absolute scratch directory holding only the manifests and the lockfile. */
  manifestDir: string;
  runId: string;
  signal: AbortSignal;
  timeoutMs: number;
}

export interface AuditRunResult {
  /** `completed`: npm printed a report (exit 0 or 1); `error`: it could not (no network, podman failure, timeout). */
  status: 'completed' | 'error';
  /** npm's stdout (the JSON report), capped; untrusted. */
  report: Buffer;
  /** Combined output, capped, for the stored log. */
  log: Buffer;
  exitCode: number | null;
  durationMs: number;
  summary: string;
  aborted: boolean;
}

/**
 * Phase 6 (REQ-31): the release image's runtime dependencies, installed offline in the sandbox (no network, no scripts)
 * from the per-lockfile npm cache the release's install step warmed, into the assembled image context.
 */
export const RUNTIME_INSTALL_COMMAND: readonly string[] = ['npm', 'ci', '--omit=dev', '--offline', '--ignore-scripts', '--no-audit', '--no-fund', '--workspace=api'];

export interface RuntimeInstallRequest {
  /** The image context's `app/` (manifests, lockfile, build outputs); mounted at /workspace. */
  appDir: string;
  runId: string;
  signal: AbortSignal;
  timeoutMs: number;
}

export interface SandboxRunner {
  readonly name: 'podman' | 'fake';
  run(request: SandboxRunRequest): Promise<SandboxRunResult>;
  /** Phase 6: `npm ci --omit=dev --offline --ignore-scripts --workspace=api` with no network (REQ-31). */
  runtimeInstall?(request: RuntimeInstallRequest): Promise<SandboxRunResult>;
  /** Phase 5: the dependency audit container. */
  audit(request: AuditRunRequest): Promise<AuditRunResult>;
  /** Kills and removes every container of a run (a run abandoned by a crashed worker, QA-1). */
  killRun?(runId: string): Promise<void>;
}

/**
 * The audit command (never a shell string). `npm audit` runs no lifecycle scripts; ignore-scripts is set as well. One
 * retry and a 10 s fetch timeout (P-5): a slow registry fails the audit fast (the orchestrator falls back to a recent
 * cached result) instead of holding a container for npm's default retries.
 */
export const AUDIT_COMMAND: readonly string[] = ['npm', 'audit', '--json', '--package-lock-only', '--ignore-scripts', '--fetch-retries=1', '--fetch-timeout=10000'];
/** The audit report is capped at this many bytes; a larger one is an error. */
export const AUDIT_REPORT_MAX_BYTES = 4 * 1024 * 1024;

/** The command each step runs inside the container (never a shell string). */
export const STEP_COMMANDS: Record<SandboxStep, readonly string[]> = {
  // --ignore-scripts: no package lifecycle script runs, even with registry network (ADR 0010).
  install: ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
  build: ['npm', 'run', 'build'],
  // Phase 5 (ADR 0012): ESLint with --no-inline-config (the template's protected `lint` script); no network.
  lint: ['npm', 'run', 'lint'],
  test: ['npm', 'test'],
};

export class SandboxError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, options);
    this.name = 'SandboxError';
  }
}
