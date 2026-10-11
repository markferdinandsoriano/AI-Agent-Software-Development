import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  type GenerateRequest,
  type GenerateResult,
  type ModelTransport,
  type RateLimitInfo,
  TransportError,
  type WindowObservation,
  type WindowSink,
} from '../types.ts';
import { parseClaudeRateLimitEvent } from './claude-stream.ts';
import { claudeResultErrorStatus, parseClaudeResult } from './envelope.ts';
import { type CliRunResult, runCli } from './process.ts';
import { redactDiagnostics } from './redact.ts';

/**
 * Variables the CLI child may see. Verified 2026-10-10 with CLI v2.1.296: PATH, HOME, USER, LANG and TMPDIR are
 * enough to authenticate (credentials are read from $HOME/.claude); without HOME it reports "Not logged in".
 * CLAUDE_CONFIG_DIR is passed when set because it relocates those credentials. Everything else (DATABASE_URL,
 * ANTHROPIC_API_KEY, which would switch billing, and the parent's Claude Code session variables) is withheld.
 */
export const CLI_ENV_ALLOWLIST = ['PATH', 'HOME', 'USER', 'LANG', 'TMPDIR', 'CLAUDE_CONFIG_DIR'] as const;

export function cliEnvironment(source: Record<string, string | undefined>): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CLI_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  return env;
}

/** The file tools a coding call gets (ADR 0010): no shell, no web, no MCP. */
export const CODING_TOOLS = 'Read,Write,Edit,Glob,Grep';
/** The read-only tools a reviewer gets (ADR 0013): no write tool, no shell, no web, no MCP. */
export const REVIEW_TOOLS = 'Read,Glob,Grep';

/**
 * The exact argv (ADR 0007): no tools (`--tools ""`), no MCP servers (`--strict-mcp-config`), no setting sources
 * (`--setting-sources ""`), no session files. That user memory (~/.claude/CLAUDE.md and its imports) stays out of the
 * prompt is verified by probe, not guaranteed by a flag: see ADR 0007 (re-probe on CLI upgrades).
 *
 * Phase 7 (ADR 0018): `--output-format stream-json --verbose`, the only format that carries the `rate_limit_event`
 * window report; no spend cap (`--max-budget-usd` was removed with the dollar limits). Every other flag is unchanged.
 *
 * With a workspace (Phase 4 coding, ADR 0010): the file tools only, edits accepted without prompting, and still no
 * MCP, settings or session; never `--add-dir`, so the CLI's policy confines reads and writes to the working directory
 * (the workspace). Probed 2026-10-10: reads and writes outside are refused (`permission_denials`).
 *
 * With a read-mode workspace (Phase 5 reviewers, ADR 0013): `Read,Glob,Grep` only, no permission mode, no `--add-dir`;
 * the export of the head commit is the working directory. The edit-mode and no-workspace argv are unchanged.
 */
export function buildClaudeArgs(request: Pick<GenerateRequest, 'model' | 'system' | 'outputJsonSchema' | 'workspace'>): string[] {
  const tools = !request.workspace
    ? ['--tools', '']
    : request.workspace.mode === 'read'
      ? ['--tools', REVIEW_TOOLS]
      : ['--tools', CODING_TOOLS, '--permission-mode', 'acceptEdits'];
  return [
    '-p',
    '--output-format',
    'stream-json',
    '--verbose',
    '--model',
    request.model,
    '--system-prompt',
    request.system,
    '--json-schema',
    JSON.stringify(request.outputJsonSchema),
    ...tools,
    '--strict-mcp-config',
    '--setting-sources',
    '',
    '--no-session-persistence',
  ];
}

/** Receives transport warnings (an unusable window report, REQ-34): one per call, never prompt data. */
export type TransportWarn = (message: string, fields: Record<string, unknown>) => void;

export interface ClaudeCliTransportOptions {
  /** Executable path (`CLAUDE_CLI_PATH`); a bare name is resolved through PATH. */
  cliPath: string;
  /** Delay between SIGTERM and SIGKILL to the process group. */
  killGraceMs?: number;
  /** Source of the allowlisted variables (defaults to process.env). */
  envSource?: Record<string, string | undefined>;
  /** Parent directory for the per-call empty working directory. */
  tmpRoot?: string;
  /** More stdout than this in one call is a model_error; the process group is killed. Default 64 MiB (REQ-54). */
  stdoutLimitBytes?: number;
  /** Longer JSONL lines are skipped, never buffered whole. Default 1 MiB (REQ-54). */
  lineLimitBytes?: number;
  /** Phase 7: receives the window report of each call as soon as it is parsed (the worker stores it, REQ-35). */
  onWindows?: WindowSink;
  /** The `claude --version` the worker detected at startup, stored with each observation. */
  cliVersion?: string | null;
  onWarning?: TransportWarn;
}

/** REQ-57: a model_error while the provider's last utilization was this high keeps a redacted diagnostic tail. */
export const RATE_LIMIT_CAPTURE_UTILIZATION = 0.95;

/**
 * P2: a long call can emit thousands of `rate_limit_event`s; each sink call is a database upsert. Observations are
 * coalesced to the latest per (provider, window) and flushed at most this often, at call end, and at once when a report
 * is rejected or names a window limited (that report stops the call).
 */
export const WINDOW_FLUSH_INTERVAL_MS = 1_000;

interface ClaudeCallState {
  result: unknown;
  lastObservations: WindowObservation[];
  rejected: RateLimitInfo | null;
  invalidReport: string | null;
  /** Observations not yet given to the sink, latest per (provider, window). */
  pendingWindows: Map<string, WindowObservation>;
  /** Date.now() of the last flush (0: never, so the first report is stored at once). */
  lastFlushAt: number;
}

type Accounting = { usage?: GenerateResult['usage']; costUsd?: string | null };

export class ClaudeCliTransport implements ModelTransport {
  readonly name = 'claude-cli' as const;
  /** Bytes of stdout read in the most recent call (diagnostics and tests). */
  lastStdoutBytes = 0;
  private readonly options: Required<Omit<ClaudeCliTransportOptions, 'envSource' | 'onWindows' | 'cliVersion' | 'onWarning'>> & {
    envSource: Record<string, string | undefined>;
    onWindows: WindowSink | undefined;
    cliVersion: string | null;
    onWarning: TransportWarn | undefined;
  };

  constructor(options: ClaudeCliTransportOptions) {
    this.options = {
      cliPath: options.cliPath,
      killGraceMs: options.killGraceMs ?? 5_000,
      stdoutLimitBytes: options.stdoutLimitBytes ?? 64 * 1024 * 1024,
      lineLimitBytes: options.lineLimitBytes ?? 1024 * 1024,
      envSource: options.envSource ?? process.env,
      tmpRoot: options.tmpRoot ?? tmpdir(),
      onWindows: options.onWindows,
      cliVersion: options.cliVersion ?? null,
      onWarning: options.onWarning,
    };
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    if (request.signal.aborted) throw new TransportError('aborted', 'The run was stopped before the model call.');
    if (request.workspace) {
      // The caller owns the workspace (created before, deleted after the run); it is the CLI's only reachable directory.
      if (!path.isAbsolute(request.workspace.dir)) throw new TransportError('model_error', 'The workspace must be an absolute path.');
      return this.call(request, request.workspace.dir);
    }
    const cwd = await mkdtemp(path.join(this.options.tmpRoot, 'aico-run-'));
    try {
      return await this.call(request, cwd);
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  private emitWindows(observations: WindowObservation[]): void {
    if (observations.length === 0 || !this.options.onWindows) return;
    try {
      this.options.onWindows(observations);
    } catch {
      // A sink failure never fails the call (REQ-34).
    }
  }

  private flushWindows(state: ClaudeCallState): void {
    if (state.pendingWindows.size === 0) return;
    const observations = [...state.pendingWindows.values()];
    state.pendingWindows.clear();
    state.lastFlushAt = Date.now();
    this.emitWindows(observations);
  }

  private async call(request: GenerateRequest, cwd: string): Promise<GenerateResult> {
    const state: ClaudeCallState = { result: undefined, lastObservations: [], rejected: null, invalidReport: null, pendingWindows: new Map(), lastFlushAt: 0 };
    const run = await runCli({
      cliPath: this.options.cliPath,
      args: buildClaudeArgs(request),
      cwd,
      env: cliEnvironment(this.options.envSource),
      stdin: request.prompt,
      timeoutMs: request.timeoutMs,
      signal: request.signal,
      killGraceMs: this.options.killGraceMs,
      maxLineBytes: this.options.lineLimitBytes,
      maxStdoutBytes: this.options.stdoutLimitBytes,
      onBytes: (total) => (this.lastStdoutBytes = total),
      notFoundMessage: 'The Claude CLI was not found on the worker host.',
      onLine: (line) => this.onLine(line, state),
    });
    // P2: whatever is still coalesced is stored when the call ends (success, failure, timeout or abort).
    this.flushWindows(state);
    if (state.invalidReport) {
      this.options.onWarning?.('Unusable Claude window report ignored', { provider: 'anthropic', reason: state.invalidReport });
    }
    return this.finish(run, state);
  }

  /** Keeps only what the call needs: the `result` event and the latest window report (REQ-54). */
  private onLine(line: string, state: ClaudeCallState): 'stop' | undefined {
    let event: unknown;
    try {
      event = JSON.parse(line);
    } catch {
      return undefined; // Not JSON (a stray log line): ignored; a call without a result event fails below.
    }
    if (typeof event !== 'object' || event === null) return undefined;
    const type = (event as { type?: unknown }).type;
    if (type === 'result') {
      state.result = event;
      return undefined;
    }
    if (type !== 'rate_limit_event') return undefined;
    const report = parseClaudeRateLimitEvent(event, new Date(), this.options.cliVersion);
    if (report.kind === 'invalid') {
      state.invalidReport ??= report.reason;
      return undefined;
    }
    if (report.kind !== 'report') return undefined;
    state.lastObservations = report.observations;
    for (const observation of report.observations) state.pendingWindows.set(`${observation.provider}:${observation.window}`, observation);
    if (report.rejected || report.observations.some((o) => o.limited) || Date.now() - state.lastFlushAt >= WINDOW_FLUSH_INTERVAL_MS) this.flushWindows(state);
    if (report.rejected) {
      // §8.5 rule 1: the provider refused the call; stop now instead of waiting through the CLI's retries.
      state.rejected = report.rejected;
      return 'stop';
    }
    return undefined;
  }

  private finish(run: CliRunResult, state: ClaudeCallState): GenerateResult {
    if (state.rejected) throw this.rateLimited(state.rejected, state);
    if (run.stopReason === 'timeout') throw new TransportError('timeout', 'The model call timed out.', { detail: run.stderr });
    if (run.stopReason === 'aborted') throw new TransportError('aborted', 'The run was stopped during the model call.', { detail: run.stderr });
    if (run.stopReason === 'overflow') throw new TransportError('model_error', 'The model CLI response was too large.');
    if (state.result === undefined) {
      const message =
        run.code === 0
          ? 'The model CLI returned an unreadable response.'
          : `The model CLI exited with ${run.code === null ? `signal ${run.signal}` : `code ${run.code}`}.`;
      throw new TransportError('model_error', message, { detail: this.diagnostics(run, state) });
    }
    // §8.5 rule 2: an error result with HTTP 429 is the provider's rate limit.
    if (claudeResultErrorStatus(state.result) === 429) {
      const fromReport = state.lastObservations.find((o) => o.utilization >= 1) ?? state.lastObservations.find((o) => o.window === 'five_hour');
      let accounting: Accounting = {};
      try {
        parseClaudeResult(state.result);
      } catch (error) {
        if (error instanceof TransportError && error.usage) accounting = { usage: error.usage, costUsd: error.costUsd ?? null };
      }
      throw this.rateLimited({ provider: 'anthropic', window: fromReport?.window ?? null, resetsAt: fromReport?.resetsAt ?? null, limitType: null }, state, accounting);
    }
    try {
      return { ...parseClaudeResult(state.result), costSource: 'transport_reported' };
    } catch (error) {
      if (error instanceof TransportError && error.category === 'model_error' && this.nearLimit(state)) {
        throw new TransportError(error.category, error.message, {
          ...(error.usage ? { usage: error.usage, costUsd: error.costUsd ?? null } : {}),
          detail: this.diagnostics(run, state),
        });
      }
      throw error;
    }
  }

  private nearLimit(state: ClaudeCallState): boolean {
    return state.lastObservations.some((o) => o.utilization >= RATE_LIMIT_CAPTURE_UTILIZATION);
  }

  /** REQ-57: stdout and stderr tails (redacted) when the window was near its limit, else stderr only. */
  private diagnostics(run: CliRunResult, state: ClaudeCallState): string {
    if (!this.nearLimit(state)) return run.stderr;
    return redactDiagnostics(`stdout: ${run.stdoutTail}\nstderr: ${run.stderr}`);
  }

  private rateLimited(info: RateLimitInfo, state: ClaudeCallState, accounting: Accounting = {}): TransportError {
    // REQ-45 step 1: the window is marked limited with the reported reset, also when no report named it limited.
    if (info.window && info.resetsAt && !state.lastObservations.some((o) => o.window === info.window && o.limited)) {
      this.emitWindows([
        {
          provider: 'anthropic',
          window: info.window,
          utilization: state.lastObservations.find((o) => o.window === info.window)?.utilization ?? 1,
          resetsAt: info.resetsAt,
          status: 'rejected',
          limited: true,
          limitType: info.limitType,
          source: 'error',
          observedAt: new Date(),
          cliVersion: this.options.cliVersion,
        },
      ]);
    }
    return new TransportError('rate_limited', 'Claude reported its usage limit as reached.', { ...accounting, rateLimit: info });
  }
}
