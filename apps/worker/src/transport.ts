import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import {
  ClaudeCliTransport,
  cliEnvironment,
  CodexCliTransport,
  CodexRateLimitReader,
  FakeTransport,
  parseFakeScenarios,
  parseFakeUsage,
  type TransportSet,
  type TransportWarn,
  type WindowObservation,
  type WindowSink,
} from '@aico/agent-runtime';
import type { PrismaClient } from '@aico/database';
import type { Logger } from '@aico/observability';
import { recordWindowObservations } from '@aico/orchestration';
import { VERIFIED_CLI_VERSIONS } from '@aico/shared';
import { codexIoDir, type WorkerEnv } from './env.ts';

const execFileAsync = promisify(execFile);

/**
 * Phase 7 (REQ-35): stores every window observation as soon as a transport parses it, without blocking or failing the
 * call (a write failure is logged). Each upsert is logged with no prompt data (REQ-57).
 */
export function windowRecorder(prisma: PrismaClient, logger: Logger): WindowSink {
  return (observations: WindowObservation[]) => {
    recordWindowObservations(prisma, observations)
      .then(() => {
        for (const o of observations) {
          logger.info({ provider: o.provider, window: o.window, utilization: o.utilization, status: o.status, limited: o.limited, observedAt: o.observedAt.toISOString() }, 'Usage window observed');
        }
      })
      .catch((error: unknown) => logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Could not store a usage window observation'));
  };
}

export interface CliVersions {
  claude: string | null;
  codex: string | null;
}

/** `2.1.296 (Claude Code)` and `codex-cli 0.154.0` → the semver part; null when the CLI cannot be run (REQ-29). */
export async function detectCliVersions(env: Pick<WorkerEnv, 'CLAUDE_CLI_PATH' | 'CODEX_CLI_PATH'>, source: Record<string, string | undefined> = process.env): Promise<CliVersions> {
  const version = async (cliPath: string): Promise<string | null> => {
    try {
      const { stdout } = await execFileAsync(cliPath, ['--version'], { env: cliEnvironment(source), timeout: 10_000 });
      return /\d+\.\d+\.\d+/.exec(stdout)?.[0] ?? null;
    } catch {
      return null;
    }
  };
  const [claude, codex] = await Promise.all([version(env.CLAUDE_CLI_PATH), version(env.CODEX_CLI_PATH)]);
  return { claude, codex };
}

/**
 * REQ-29: a warning per CLI that is missing or differs from the version the parsers were verified against. S1: an
 * unverified Codex CLI is refused unless `allowUnverifiedCodex` (WORKER_CODEX_ALLOW_UNVERIFIED_VERSION), and the warning
 * says so; Claude stays a warning only.
 */
export function cliVersionWarnings(versions: CliVersions, allowUnverifiedCodex = false): string[] {
  const warnings: string[] = [];
  for (const [name, label, found, verified] of [
    ['claude', 'Claude', versions.claude, VERIFIED_CLI_VERSIONS.claude],
    ['codex', 'Codex', versions.codex, VERIFIED_CLI_VERSIONS.codex],
  ] as const) {
    if (found === null) warnings.push(`The ${label} CLI (${name}) was not found on the worker host: runs of agents on ${label} models will fail.`);
    else if (found !== verified && name === 'codex' && !allowUnverifiedCodex) {
      warnings.push(`The Codex CLI is ${found}; only ${verified} is verified, so runs of agents on Codex models are refused. Install ${verified}, or set WORKER_CODEX_ALLOW_UNVERIFIED_VERSION=true to allow it.`);
    } else if (found !== verified) warnings.push(`The ${label} CLI is ${found}; usage windows were verified with ${verified}. Check that windows still appear on the Usage page.`);
  }
  return warnings;
}

/**
 * The transports (REQ-16): with `cli`, Claude models run through `claude` and Codex models through `codex`; with `fake`,
 * one fake transport serves both providers. Every transport reports its window observations to the recorder.
 */
/**
 * REAL-1: the Codex window reader (`codex app-server` `account/rateLimits/read`, no model call) with the transport's
 * environment rules, I/O root and version gate. The worker reads once at start and after every Codex call.
 */
export function createCodexRateLimitReader(env: WorkerEnv, deps: { versions?: CliVersions; logger?: Logger } = {}): CodexRateLimitReader {
  return new CodexRateLimitReader({
    cliPath: env.CODEX_CLI_PATH,
    ioRoot: codexIoDir(env),
    cliVersion: deps.versions?.codex ?? null,
    requireCliVersion: env.WORKER_CODEX_ALLOW_UNVERIFIED_VERSION ? null : VERIFIED_CLI_VERSIONS.codex,
    ...(deps.logger ? { onWarning: (message: string, fields: Record<string, unknown>) => deps.logger?.warn(fields, message) } : {}),
  });
}

/** REAL-1: one Codex window read at worker start, so the Usage cards fill before the first run. Never throws. */
export async function readCodexWindowsAtStart(reader: Pick<CodexRateLimitReader, 'read'>, onWindows: WindowSink, signal?: AbortSignal): Promise<number> {
  // CR-11: a shutdown during the read stops it at once.
  const observations = await reader.read(signal).catch(() => null);
  if (observations && observations.length > 0) onWindows(observations);
  return observations?.length ?? 0;
}

export function createTransports(
  env: WorkerEnv,
  deps: { onWindows?: WindowSink; versions?: CliVersions; logger?: Logger; codexRateLimits?: Pick<CodexRateLimitReader, 'read'> } = {},
): TransportSet {
  const onWarning: TransportWarn | undefined = deps.logger ? (message, fields) => deps.logger?.warn(fields, message) : undefined;
  switch (env.WORKER_MODEL_TRANSPORT) {
    case 'cli': {
      const claude = new ClaudeCliTransport({ cliPath: env.CLAUDE_CLI_PATH, cliVersion: deps.versions?.claude ?? null, ...(deps.onWindows ? { onWindows: deps.onWindows } : {}), ...(onWarning ? { onWarning } : {}) });
      const codex = new CodexCliTransport({
        cliPath: env.CODEX_CLI_PATH,
        ioRoot: codexIoDir(env),
        cliVersion: deps.versions?.codex ?? null,
        // S1: an unverified Codex CLI is refused unless the worker explicitly allows it.
        requireCliVersion: env.WORKER_CODEX_ALLOW_UNVERIFIED_VERSION ? null : VERIFIED_CLI_VERSIONS.codex,
        rateLimitReader: deps.codexRateLimits ?? createCodexRateLimitReader(env, deps),
        ...(deps.onWindows ? { onWindows: deps.onWindows } : {}),
        ...(onWarning ? { onWarning } : {}),
      });
      return { forProvider: (provider) => (provider === 'openai' ? codex : claude) };
    }
    case 'fake': {
      const fake = new FakeTransport({
        delayMs: env.WORKER_FAKE_DELAY_MS,
        scenarios: parseFakeScenarios(env.WORKER_FAKE_SCENARIOS),
        usage: parseFakeUsage(env.WORKER_FAKE_USAGE),
        ...(deps.onWindows ? { onWindows: deps.onWindows } : {}),
      });
      return { forProvider: () => fake };
    }
    case 'anthropic-api':
      throw new Error('The anthropic-api transport is not implemented yet (ADR 0007).');
  }
}

/** Startup warning for the real transports (pnpm dev runs the worker with cli by default). */
export function transportWarning(env: WorkerEnv): string | null {
  if (env.WORKER_MODEL_TRANSPORT !== 'cli') return null;
  return (
    'Model transport is cli: agent runs use the Claude and Codex subscription logins on this machine and count against ' +
    'their usage windows. Set WORKER_MODEL_TRANSPORT=fake to run without them.'
  );
}
