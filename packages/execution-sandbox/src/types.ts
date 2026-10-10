/** The sandbox steps, in order (ADR 0010). Mirrors CHECK_STEPS in @aico/shared (this package uses Node built-ins only). */
export const SANDBOX_STEPS = ['install', 'build', 'test'] as const;
export type SandboxStep = (typeof SANDBOX_STEPS)[number];

/** Mirrors CHECK_RUN_STATUSES in @aico/shared. */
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

export interface SandboxRunner {
  readonly name: 'podman' | 'fake';
  run(request: SandboxRunRequest): Promise<SandboxRunResult>;
  /** Kills and removes every container of a run (a run abandoned by a crashed worker, QA-1). */
  killRun?(runId: string): Promise<void>;
}

/** The command each step runs inside the container (never a shell string). */
export const STEP_COMMANDS: Record<SandboxStep, readonly string[]> = {
  // --ignore-scripts: no package lifecycle script runs, even with registry network (ADR 0010).
  install: ['npm', 'ci', '--ignore-scripts', '--no-audit', '--no-fund'],
  build: ['npm', 'run', 'build'],
  test: ['npm', 'test'],
};

export class SandboxError extends Error {
  constructor(message: string, options: { cause?: unknown } = {}) {
    super(message, options);
    this.name = 'SandboxError';
  }
}
