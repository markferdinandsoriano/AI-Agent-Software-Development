import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { z } from 'zod';
import type { UsageWindow } from '@aico/shared';
import type { WindowObservation } from '../types.ts';
import { windowValuesUsable } from './claude-stream.ts';
import type { TransportWarn } from './claude-cli.ts';
import { CODEX_DISABLED_FEATURES, CODEX_IO_PREFIX, codexEnvironment } from './codex-cli.ts';
import { runCli } from './process.ts';

/**
 * Codex subscription windows (REAL-1, ADR 0018 amendment). `codex exec --json` reports no window (verified with
 * codex-cli 0.154.0), so after each Codex call, and once at worker start, the worker asks the Codex CLI itself:
 * `codex app-server` over stdio JSON-RPC, `initialize` → `initialized` → `account/rateLimits/read`. That is a read-only
 * account query the CLI answers with its own login (no model call, nothing spent); the platform never handles the token.
 * The method is experimental, so the response is parsed with a strict schema of only the fields below, fixture-tested per
 * verified CLI version, and any failure degrades to "no observation".
 *
 * Only `rateLimits.primary` / `secondary` `{ usedPercent 0–100, windowDurationMins, resetsAt (epoch seconds) }` and
 * `rateLimitReachedType` are read. Plan, credits, account id, limit ids and reset credits are dropped by the schema and
 * never stored or logged (REQ-56); the raw response is never logged.
 */
const windowSchema = z.object({
  usedPercent: z.number(),
  windowDurationMins: z.number().int().nullable().optional(),
  resetsAt: z.number().nullable().optional(),
});
export const codexRateLimitsResultSchema = z.object({
  rateLimits: z.object({
    primary: windowSchema.nullable().optional(),
    secondary: windowSchema.nullable().optional(),
    rateLimitReachedType: z.string().min(1).nullable().optional(),
  }),
});

/** Windows are mapped by their duration, never by position; other durations are ignored. */
const WINDOW_BY_MINUTES: Record<number, UsageWindow> = { 300: 'five_hour', 10080: 'seven_day' };

/** The request id of `account/rateLimits/read` in the exchange below. */
const READ_ID = 2;

/** The exchange, written at once; the server answers in order. stdin stays open (it exits at end of input). */
export const CODEX_RATE_LIMIT_REQUESTS = [
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'aico-worker', version: '1' } } },
  { method: 'initialized' },
  { id: READ_ID, method: 'account/rateLimits/read' },
] as const;

/**
 * The argv: the stdio transport, no analytics or update check, and the same features off as a Codex call (apps,
 * plugins, multi-agent, skills, browser…). It starts no thread and makes no model call.
 */
export function buildCodexAppServerArgs(): string[] {
  return [
    'app-server',
    '--listen',
    'stdio://',
    '-c',
    'analytics.enabled=false',
    '-c',
    'check_for_update_on_startup=false',
    ...CODEX_DISABLED_FEATURES.flatMap((feature) => ['--disable', feature]),
  ];
}

export type CodexRateLimitParse = { kind: 'ok'; observations: WindowObservation[] } | { kind: 'invalid'; reason: string };

/**
 * The `account/rateLimits/read` result as window observations. `utilization = usedPercent / 100`. A window is `limited`
 * when its usedPercent is at least 100, or when the server sets `rateLimitReachedType` (one of `rate_limit_reached`,
 * `workspace_*_usage_limit_reached`, `workspace_*_credits_depleted` in the 0.154.0 protocol schema). That value names no
 * window, so it marks the windows at 100% or, when none is, only the fullest one (the earlier reset on a tie): marking
 * both would hold Codex until the weekly reset for a 5-hour limit. Its value is kept as `limitType` (at most 40
 * characters). Out-of-range values make the whole report unusable (REQ-34).
 */
export function parseCodexRateLimits(result: unknown, now: Date, cliVersion: string | null): CodexRateLimitParse {
  const parsed = codexRateLimitsResultSchema.safeParse(result);
  if (!parsed.success) return { kind: 'invalid', reason: 'unexpected rate limits shape' };
  const { primary, secondary, rateLimitReachedType } = parsed.data.rateLimits;
  const reached = rateLimitReachedType ?? null;
  const observations: WindowObservation[] = [];
  for (const entry of [primary, secondary]) {
    if (!entry || typeof entry.windowDurationMins !== 'number' || typeof entry.resetsAt !== 'number') continue;
    const window = WINDOW_BY_MINUTES[entry.windowDurationMins];
    if (!window || observations.some((o) => o.window === window)) continue;
    const utilization = entry.usedPercent / 100;
    const resetsAt = new Date(entry.resetsAt > 1e11 ? entry.resetsAt : entry.resetsAt * 1000);
    if (!windowValuesUsable(utilization, resetsAt, now)) return { kind: 'invalid', reason: `out-of-range ${window} values` };
    observations.push({ provider: 'openai', window, utilization, resetsAt, status: null, limited: entry.usedPercent >= 100, limitType: null, source: 'account', observedAt: now, cliVersion });
  }
  if (reached !== null && observations.length > 0) {
    const full = observations.filter((o) => o.limited);
    const fullest = [...observations].sort((a, b) => b.utilization - a.utilization || a.resetsAt.getTime() - b.resetsAt.getTime())[0];
    const marked = full.length > 0 ? full : fullest ? [fullest] : [];
    for (const o of marked) {
      o.limited = true;
      o.limitType = reached.slice(0, 40);
    }
  }
  return { kind: 'ok', observations };
}

export interface CodexRateLimitReaderOptions {
  cliPath: string;
  envSource?: Record<string, string | undefined>;
  /** Parent of the per-read empty working directory. */
  tmpRoot?: string;
  /** Parent of the per-read TMPDIR (the worker's Codex I/O root, outside workspaces and /tmp). */
  ioRoot?: string;
  cliVersion?: string | null;
  /** The same version gate as the transport: when set and different from `cliVersion`, nothing is spawned. */
  requireCliVersion?: string | null;
  timeoutMs?: number;
  killGraceMs?: number;
  onWarning?: TransportWarn;
}

/** Reads the Codex windows; null when there is no usable observation (never throws). */
export class CodexRateLimitReader {
  private warned = false;
  private readonly options: Required<Omit<CodexRateLimitReaderOptions, 'onWarning' | 'cliVersion' | 'requireCliVersion' | 'envSource'>> & {
    envSource: Record<string, string | undefined>;
    cliVersion: string | null;
    requireCliVersion: string | null;
    onWarning: TransportWarn | undefined;
  };

  constructor(options: CodexRateLimitReaderOptions) {
    this.options = {
      cliPath: options.cliPath,
      envSource: options.envSource ?? process.env,
      tmpRoot: options.tmpRoot ?? tmpdir(),
      ioRoot: options.ioRoot ?? tmpdir(),
      cliVersion: options.cliVersion ?? null,
      requireCliVersion: options.requireCliVersion ?? null,
      timeoutMs: options.timeoutMs ?? 10_000,
      killGraceMs: options.killGraceMs ?? 2_000,
      onWarning: options.onWarning,
    };
  }

  /** `signal` (CR-11): an abort ends the read at once (the process group is killed); no warning, no observation. */
  async read(signal: AbortSignal = new AbortController().signal): Promise<WindowObservation[] | null> {
    if (signal.aborted) return null;
    try {
      return await this.readOnce(signal);
    } catch {
      this.warn('read failed');
      return null;
    }
  }

  /** One warning per reader (per worker), with a reason category only: never the response or stderr. */
  private warn(reason: string): void {
    if (this.warned) return;
    this.warned = true;
    this.options.onWarning?.('Codex usage windows could not be read; the Usage page shows no new Codex figure', { provider: 'openai', reason });
  }

  private async readOnce(signal: AbortSignal): Promise<WindowObservation[] | null> {
    const { requireCliVersion, cliVersion } = this.options;
    if (requireCliVersion !== null && cliVersion !== requireCliVersion) {
      this.warn('unverified Codex CLI version');
      return null;
    }
    let cwd: string | null = null;
    let io: string | null = null;
    try {
      cwd = await mkdtemp(path.join(this.options.tmpRoot, 'aico-codex-run-'));
      await mkdir(this.options.ioRoot, { recursive: true, mode: 0o700 });
      io = await mkdtemp(path.join(this.options.ioRoot, CODEX_IO_PREFIX));
      const tmp = path.join(io, 'tmp');
      await mkdir(tmp, { mode: 0o700 });
      let answer: unknown;
      let answered = false;
      const run = await runCli({
        cliPath: this.options.cliPath,
        args: buildCodexAppServerArgs(),
        cwd,
        env: codexEnvironment(this.options.envSource, tmp),
        stdin: `${CODEX_RATE_LIMIT_REQUESTS.map((m) => JSON.stringify(m)).join('\n')}\n`,
        keepStdinOpen: true,
        timeoutMs: this.options.timeoutMs,
        signal,
        killGraceMs: this.options.killGraceMs,
        maxLineBytes: 256 * 1024,
        maxStdoutBytes: 4 * 1024 * 1024,
        notFoundMessage: 'The Codex CLI was not found on the worker host.',
        onLine: (line) => {
          let message: unknown;
          try {
            message = JSON.parse(line);
          } catch {
            return undefined;
          }
          if (typeof message !== 'object' || message === null || (message as { id?: unknown }).id !== READ_ID) return undefined;
          answered = true;
          answer = message;
          return 'stop'; // The answer is in: the process group is killed.
        },
      });
      if (!answered) {
        if (run.stopReason === 'aborted') return null;
        this.warn(run.stopReason === 'timeout' ? 'timeout' : 'no answer');
        return null;
      }
      const result = (answer as { result?: unknown; error?: unknown }).result;
      if (result === undefined) {
        this.warn('error response');
        return null;
      }
      const parsed = parseCodexRateLimits(result, new Date(), cliVersion);
      if (parsed.kind === 'invalid') {
        this.warn(parsed.reason);
        return null;
      }
      return parsed.observations;
    } finally {
      if (io) await rm(io, { recursive: true, force: true });
      if (cwd) await rm(cwd, { recursive: true, force: true });
    }
  }
}
