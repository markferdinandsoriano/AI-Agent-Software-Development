import { execFile } from 'node:child_process';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { providerSupportsWorkspace } from '@aico/shared';
import {
  type GenerateRequest,
  type GenerateResult,
  type ModelTransport,
  type RateLimitInfo,
  TransportError,
  type WindowObservation,
  type WindowSink,
} from '../types.ts';
import type { TransportWarn } from './claude-cli.ts';
import { applyCodexEvent, type CodexCallState, newCodexCallState } from './codex-stream.ts';
import { codexOutputSchema, stripOptionalNulls } from './codex-schema.ts';
import { type CliRunResult, runCli } from './process.ts';
import { redactDiagnostics } from './redact.ts';

const execFileAsync = promisify(execFile);

/**
 * Variables the Codex child may see (REQ-20): enough to find the binary and its login (`CODEX_HOME`, else `~/.codex`).
 * `OPENAI_API_KEY`, `CODEX_API_KEY` and `CODEX_ACCESS_TOKEN` (each would switch authentication or billing),
 * `DATABASE_URL` and every other variable are withheld. `TMPDIR` is replaced by a per-call directory.
 */
export const CODEX_ENV_ALLOWLIST = ['PATH', 'HOME', 'USER', 'LANG', 'CODEX_HOME'] as const;

export function codexEnvironment(source: Record<string, string | undefined>, tmpDir: string): Record<string, string> {
  const env: Record<string, string> = {};
  for (const key of CODEX_ENV_ALLOWLIST) {
    const value = source[key];
    if (value !== undefined) env[key] = value;
  }
  env.TMPDIR = tmpDir;
  return env;
}

/**
 * Features turned off for every call: apps, plugins, multi-agent, skills search, browser and computer use, image tools,
 * hooks, memories, goals, tool suggestions, remote plugins, the code-mode host, shell snapshots and dependency installs.
 * Every name was checked against `codex features list` (0.154.0); an unknown name makes Codex refuse to start.
 */
export const CODEX_DISABLED_FEATURES = [
  'apps',
  'plugins',
  'multi_agent',
  'skill_search',
  'browser_use',
  'computer_use',
  'image_generation',
  'hooks',
  'memories',
  'goals',
  'tool_suggest',
  'remote_plugin',
  'in_app_browser',
  'code_mode_host',
  'view_image',
  'sleep_tool',
  'shell_snapshot',
  'workspace_dependencies',
] as const;
/** Planning calls have no tool at all (R3): no shell, no unified exec. */
export const CODEX_PLANNING_DISABLED_FEATURES = ['shell_tool', 'unified_exec'] as const;

/** Flags that are never passed in any mode (REQ-18); asserted by the argv tests. */
export const CODEX_FORBIDDEN_FLAGS = [
  'danger-full-access',
  '--dangerously-bypass-approvals-and-sandbox',
  '--dangerously-bypass-hook-trust',
  '--add-dir',
  '--worktree',
  '--oss',
  '--profile',
  '-p',
  '--image',
  '-i',
  '--approve-for-me',
] as const;

/** A TOML basic string for `-c key=value` (Codex parses the value as TOML; a raw string could parse as a number). */
export function tomlString(value: string): string {
  // Lone surrogates have no TOML escape: replace them (U+FFFD) so the value still parses as one string.
  const json = JSON.stringify(value.replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, '\uFFFD'));
  // JSON escapes U+0000–U+001F; TOML also forbids a raw U+007F, and the C1 controls (U+0080–U+009F) are escaped too so
  // no control character ever reaches argv raw (S6).
  return json.replace(/[\u007F-\u009F]/g, (c) => `\\u${c.charCodeAt(0).toString(16).toUpperCase().padStart(4, '0')}`);
}

export interface CodexArgsInput {
  model: string;
  system: string;
  /** The per-call working directory (planning: a fresh empty directory). */
  cwd: string;
  /** Worker-owned files outside cwd: the strict output schema, the last message, and the model catalog. */
  schemaPath: string;
  outputPath: string;
  catalogPath: string;
}

/**
 * The exact argv of a planning call (§8.3, R3), spawned without a shell with the prompt on stdin:
 *
 * - `--sandbox read-only` and no shell or exec tool: the model has no tool at all;
 * - `--ephemeral` (no session files: prompts hold organization data), `--ignore-user-config` (no config.toml, so no
 *   MCP servers, profiles or providers), `--ignore-rules`, `--skip-git-repo-check`;
 * - host context kept out of the prompt (REQ-25, verified with `codex debug prompt-input` against a canary home):
 *   no project docs (`project_doc_max_bytes=0`), no apps, collaboration, permissions or environment blocks, no skills
 *   (`skills.include_instructions=false`), and a model catalog without the multi-agent and skills/apps/plugins usage
 *   instructions (`model_catalog_json`);
 * - no web search, update check or analytics; commands would get only the core environment;
 * - the system prompt as `developer_instructions` (a TOML string), the role's strict schema via `--output-schema`, and
 *   the answer written to `-o`.
 */
export function buildCodexArgs(input: CodexArgsInput): string[] {
  return [
    'exec',
    '--json',
    '-m',
    input.model,
    '--sandbox',
    'read-only',
    '-C',
    input.cwd,
    '--skip-git-repo-check',
    '--ephemeral',
    '--ignore-user-config',
    '--ignore-rules',
    '--output-schema',
    input.schemaPath,
    '-o',
    input.outputPath,
    '-c',
    'approval_policy="never"',
    '-c',
    'project_doc_max_bytes=0',
    '-c',
    'include_apps_instructions=false',
    '-c',
    'include_collaboration_mode_instructions=false',
    '-c',
    'include_permissions_instructions=false',
    '-c',
    'include_environment_context=false',
    '-c',
    'skills.include_instructions=false',
    '-c',
    'skills.bundled.enabled=false',
    '-c',
    'web_search="disabled"',
    '-c',
    'check_for_update_on_startup=false',
    '-c',
    'analytics.enabled=false',
    '-c',
    'shell_environment_policy.inherit="core"',
    '-c',
    `model_catalog_json=${tomlString(input.catalogPath)}`,
    '-c',
    `developer_instructions=${tomlString(input.system)}`,
    ...CODEX_DISABLED_FEATURES.flatMap((feature) => ['--disable', feature]),
    ...CODEX_PLANNING_DISABLED_FEATURES.flatMap((feature) => ['--disable', feature]),
    '-',
  ];
}

/**
 * The model catalog Codex is given (REQ-25): its own bundled catalog (`codex debug models`, no model call) with the
 * multi-agent mode and the skills, apps and plugins usage instructions removed from every model, so none of those
 * host blocks reach the prompt.
 */
export function sanitizeCodexCatalog(raw: unknown): { models: Record<string, unknown>[] } {
  const models = (typeof raw === 'object' && raw !== null && Array.isArray((raw as { models?: unknown }).models) ? (raw as { models: unknown[] }).models : []).filter(
    (m): m is Record<string, unknown> => typeof m === 'object' && m !== null,
  );
  return {
    models: models.map((model) => {
      const copy: Record<string, unknown> = { ...model };
      delete copy.multi_agent_version;
      delete copy.multi_agent_reasoning_effort;
      copy.include_skills_usage_instructions = false;
      copy.include_apps_usage_instructions = false;
      copy.include_plugin_usage_instructions = false;
      return copy;
    }),
  };
}

export interface CodexCliTransportOptions {
  /** Executable path (`CODEX_CLI_PATH`); a bare name is resolved through PATH. */
  cliPath: string;
  killGraceMs?: number;
  envSource?: Record<string, string | undefined>;
  /** Parent of the per-call empty working directory. */
  tmpRoot?: string;
  /**
   * Parent of the per-call I/O directory (schema, last message, catalog, TMPDIR). The worker passes a directory it
   * owns outside every workspace and outside /tmp (REQ-19); tests default to the OS temp directory.
   */
  ioRoot?: string;
  stdoutLimitBytes?: number;
  lineLimitBytes?: number;
  onWindows?: WindowSink;
  cliVersion?: string | null;
  onWarning?: TransportWarn;
  /**
   * S1: when set, every call is refused (nothing spawned) unless `cliVersion` equals it. The worker passes the verified
   * Codex version unless `WORKER_CODEX_ALLOW_UNVERIFIED_VERSION=true`: an unverified CLI may emit events (tool items,
   * window reports) this transport does not recognize.
   */
  requireCliVersion?: string | null;
  /**
   * REAL-1: reads the Codex windows after each call (`codex app-server` `account/rateLimits/read`, no model call); the
   * stream itself carries none. Null or absent: no window is recorded. It must never throw (the reader degrades to null).
   */
  rateLimitReader?: { read(signal?: AbortSignal): Promise<WindowObservation[] | null> } | null;
}

/** Prefix of each call's I/O directory under `ioRoot`; the worker sweeps crash leftovers by it (CR-6). */
export const CODEX_IO_PREFIX = 'aico-codex-io-';

/** REQ-57: a model_error while the provider's last utilization was this high keeps a redacted diagnostic tail. */
const CAPTURE_UTILIZATION = 0.95;

export class CodexCliTransport implements ModelTransport {
  readonly name = 'codex-cli' as const;
  lastStdoutBytes = 0;
  private catalog: Promise<string> | null = null;
  private readonly options: Required<Omit<CodexCliTransportOptions, 'envSource' | 'onWindows' | 'cliVersion' | 'onWarning' | 'requireCliVersion' | 'rateLimitReader'>> & {
    rateLimitReader: CodexCliTransportOptions['rateLimitReader'];
    envSource: Record<string, string | undefined>;
    onWindows: WindowSink | undefined;
    cliVersion: string | null;
    onWarning: TransportWarn | undefined;
    requireCliVersion: string | null;
  };

  constructor(options: CodexCliTransportOptions) {
    this.options = {
      cliPath: options.cliPath,
      killGraceMs: options.killGraceMs ?? 5_000,
      envSource: options.envSource ?? process.env,
      tmpRoot: options.tmpRoot ?? tmpdir(),
      ioRoot: options.ioRoot ?? tmpdir(),
      stdoutLimitBytes: options.stdoutLimitBytes ?? 64 * 1024 * 1024,
      lineLimitBytes: options.lineLimitBytes ?? 1024 * 1024,
      onWindows: options.onWindows,
      cliVersion: options.cliVersion ?? null,
      onWarning: options.onWarning,
      requireCliVersion: options.requireCliVersion ?? null,
      rateLimitReader: options.rateLimitReader ?? null,
    };
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    if (request.signal.aborted) throw new TransportError('aborted', 'The run was stopped before the model call.');
    // ADR 0018 amendment (A-1): no workspace mode until Codex's confinement is proven; nothing is spawned.
    if (request.workspace && !providerSupportsWorkspace('openai', request.workspace.mode ?? 'edit')) {
      throw new TransportError(
        'policy_violation',
        request.workspace.mode === 'read'
          ? 'Codex agents can’t review code yet on this computer: the sandbox isn’t verified. No model call was made.'
          : 'Codex agents can’t edit code yet on this computer: the sandbox isn’t verified. No model call was made.',
      );
    }
    this.refuseUnverifiedVersion();
    await this.refuseHostInstructions();
    // CR-5: both directories are created inside the try, so a failure after the first never leaks it.
    let cwd: string | null = null;
    let io: string | null = null;
    try {
      cwd = await mkdtemp(path.join(this.options.tmpRoot, 'aico-codex-run-'));
      await mkdir(this.options.ioRoot, { recursive: true, mode: 0o700 });
      io = await mkdtemp(path.join(this.options.ioRoot, CODEX_IO_PREFIX));
      const tmp = path.join(io, 'tmp');
      await mkdir(tmp, { mode: 0o700 });
      const env = codexEnvironment(this.options.envSource, tmp);
      const catalogPath = path.join(io, 'catalog.json');
      await writeFile(catalogPath, await this.catalogJson(env), { mode: 0o600 });
      const schemaPath = path.join(io, 'schema.json');
      await writeFile(schemaPath, JSON.stringify(codexOutputSchema(request.outputJsonSchema)), { mode: 0o600 });
      const outputPath = path.join(io, 'last-message.json');
      const state = newCodexCallState();
      const run = await runCli({
        cliPath: this.options.cliPath,
        args: buildCodexArgs({ model: request.model, system: request.system, cwd, schemaPath, outputPath, catalogPath }),
        cwd,
        env,
        stdin: request.prompt,
        timeoutMs: request.timeoutMs,
        signal: request.signal,
        killGraceMs: this.options.killGraceMs,
        maxLineBytes: this.options.lineLimitBytes,
        maxStdoutBytes: this.options.stdoutLimitBytes,
        onBytes: (total) => (this.lastStdoutBytes = total),
        notFoundMessage: 'The Codex CLI was not found on the worker host.',
        onLine: (line) => {
          applyCodexEvent(line, state, new Date());
          // S1: tool use ends the call at once (the process group is killed).
          return state.policyViolation ? 'stop' : undefined;
        },
      });
      // REAL-1: the windows are read from the Codex CLI after the call, whatever its outcome (a rate-limited call gets
      // the server's reset); not when the run was stopped, so a shutdown is never held up. Never fails the call.
      const account = request.signal.aborted ? null : await this.readAccountWindows(request.signal);
      const answer = await readFile(outputPath, 'utf8').catch(() => null);
      return this.finish(run, state, answer, request, account);
    } finally {
      if (io) await rm(io, { recursive: true, force: true });
      if (cwd) await rm(cwd, { recursive: true, force: true });
    }
  }

  /** S1: an unverified Codex CLI is refused unless the worker explicitly allows it. */
  private refuseUnverifiedVersion(): void {
    const required = this.options.requireCliVersion;
    if (required === null || this.options.cliVersion === required) return;
    throw new TransportError(
      'policy_violation',
      `The Codex CLI on the worker host is ${this.options.cliVersion ?? 'of an unknown version'}; only ${required} is verified, so Codex calls are refused. Install ${required}, or set WORKER_CODEX_ALLOW_UNVERIFIED_VERSION=true on the worker to accept the risk. No model call was made.`,
      { retryable: false },
    );
  }

  /**
   * REQ-25: the login home's global AGENTS.md (or AGENTS.override.md) always reaches Codex prompts and no flag removes it,
   * so a call is refused while one exists (existence only; the file is never read). A dedicated CODEX_HOME for the
   * worker fixes it.
   */
  private async refuseHostInstructions(): Promise<void> {
    const home = this.options.envSource.CODEX_HOME ?? path.join(this.options.envSource.HOME ?? homedir(), '.codex');
    for (const name of ['AGENTS.md', 'AGENTS.override.md']) {
      const exists = await access(path.join(home, name)).then(
        () => true,
        () => false,
      );
      if (exists) {
        throw new TransportError(
          'policy_violation',
          `The Codex login home has a global ${name}, which Codex adds to every prompt. Codex calls are refused so host instructions never reach agents; give the worker a dedicated CODEX_HOME. No model call was made.`,
        );
      }
    }
  }

  private catalogJson(env: Record<string, string>): Promise<string> {
    this.catalog ??= execFileAsync(this.options.cliPath, ['debug', 'models'], { env, maxBuffer: 16 * 1024 * 1024, timeout: 30_000 })
      .then(({ stdout }) => JSON.stringify(sanitizeCodexCatalog(JSON.parse(stdout))))
      .catch((error: unknown) => {
        this.catalog = null;
        const code = (error as NodeJS.ErrnoException).code;
        throw new TransportError(
          'model_error',
          code === 'ENOENT' ? 'The Codex CLI was not found on the worker host.' : 'The Codex model catalog could not be read; no model call was made.',
          { detail: error instanceof Error ? error.message.slice(0, 500) : String(error), retryable: code !== 'ENOENT', cause: error },
        );
      });
    return this.catalog;
  }

  /** CR-11: the run's signal stops the read too, so a cancel or shutdown never waits for it. */
  private async readAccountWindows(signal: AbortSignal): Promise<WindowObservation[] | null> {
    try {
      return (await this.options.rateLimitReader?.read(signal)) ?? null;
    } catch {
      return null;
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

  private finish(run: CliRunResult, state: CodexCallState, answer: string | null, request: GenerateRequest, account: WindowObservation[] | null): GenerateResult {
    const accounting = state.usage ? { usage: state.usage, costUsd: null } : {};
    if (state.policyViolation) {
      throw new TransportError('policy_violation', 'Codex tried to use a tool, which this call does not allow; the call was stopped and its answer discarded.', {
        ...accounting,
        detail: state.policyViolation,
        retryable: false,
      });
    }
    if (state.rateLimit) throw this.rateLimited(state.rateLimit, account, accounting);
    // REQ-35: the call's windows are stored whatever happens next.
    if (account) this.emitWindows(account);
    if (run.stopReason === 'timeout') throw new TransportError('timeout', 'The model call timed out.', { detail: run.stderr });
    if (run.stopReason === 'aborted') throw new TransportError('aborted', 'The run was stopped during the model call.', { detail: run.stderr });
    if (run.stopReason === 'overflow') throw new TransportError('model_error', 'The model CLI response was too large.', accounting);
    const near = (account ?? []).some((w) => w.utilization >= CAPTURE_UTILIZATION);
    const detail = near ? redactDiagnostics(`stdout: ${run.stdoutTail}\nstderr: ${run.stderr}`) : run.stderr;
    if (state.errorMessage || (run.code !== 0 && answer === null)) {
      throw new TransportError(
        'model_error',
        state.errorMessage ? 'The Codex call failed.' : `The model CLI exited with ${run.code === null ? `signal ${run.signal}` : `code ${run.code}`}.`,
        { ...accounting, detail: state.errorMessage ? `${redactDiagnostics(state.errorMessage)}\n${detail}` : detail },
      );
    }
    if (answer === null || answer.trim() === '') {
      throw new TransportError('model_error', 'The model CLI response contained no structured output.', { ...accounting, detail });
    }
    let output: unknown;
    try {
      output = JSON.parse(answer);
    } catch {
      throw new TransportError('model_error', 'The model CLI response contained no structured output.', { ...accounting, detail: answer.slice(0, 2000) });
    }
    return {
      output: stripOptionalNulls(output, request.outputJsonSchema),
      rawText: answer,
      usage: state.usage ?? { inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 },
      costUsd: null,
      costSource: 'transport_reported',
      stopReason: 'end_turn',
    };
  }

  /**
   * REQ-45 step 1 with the account read (REAL-1): the limited window is the one the server marks limited (the later reset
   * when both are), else the fullest; it is stored limited (`source: 'error'`) whatever its percentage, since Codex
   * refused the call. The reset is the error's own when it gave one, else that window's. Without an account read the
   * window stays unknown and the deferral uses the no-reset delay.
   */
  private rateLimited(reported: RateLimitInfo, account: WindowObservation[] | null, accounting: { usage?: GenerateResult['usage']; costUsd?: null }): TransportError {
    let info = reported;
    if (account && account.length > 0) {
      const limited = account.filter((o) => o.limited).sort((a, b) => b.resetsAt.getTime() - a.resetsAt.getTime());
      const fullest = [...account].sort((a, b) => b.utilization - a.utilization || a.resetsAt.getTime() - b.resetsAt.getTime());
      const chosen = (reported.window ? account.find((o) => o.window === reported.window) : undefined) ?? limited[0] ?? fullest[0];
      if (chosen) {
        info = { ...reported, window: chosen.window, resetsAt: reported.resetsAt ?? chosen.resetsAt, limitType: reported.limitType ?? chosen.limitType };
        this.emitWindows(
          account.map((o) => (o.window === chosen.window ? { ...o, limited: true, source: 'error' as const, limitType: info.limitType, resetsAt: info.resetsAt ?? o.resetsAt } : o)),
        );
      }
    }
    return new TransportError('rate_limited', 'Codex reported its usage limit as reached.', { ...accounting, rateLimit: info });
  }
}
