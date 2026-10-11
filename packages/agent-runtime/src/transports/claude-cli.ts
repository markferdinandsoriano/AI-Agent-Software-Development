import { spawn } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { TransportError, type GenerateRequest, type GenerateResult, type ModelTransport } from '../types.ts';
import { parseClaudeEnvelope } from './envelope.ts';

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
 * (`--setting-sources ""`), no session files, a spend cap. That user memory (~/.claude/CLAUDE.md and its imports)
 * stays out of the prompt is verified by probe, not guaranteed by a flag: see ADR 0007 (re-probe on CLI upgrades).
 *
 * With a workspace (Phase 4 coding, ADR 0010): the file tools only, edits accepted without prompting, and still no
 * MCP, settings or session; never `--add-dir`, so the CLI's policy confines reads and writes to the working directory
 * (the workspace). Probed 2026-10-10: reads and writes outside are refused (`permission_denials`).
 *
 * With a read-mode workspace (Phase 5 reviewers, ADR 0013): `Read,Glob,Grep` only, no permission mode, no `--add-dir`;
 * the export of the head commit is the working directory. The edit-mode and no-workspace argv are unchanged.
 */
export function buildClaudeArgs(request: Pick<GenerateRequest, 'model' | 'system' | 'outputJsonSchema' | 'maxBudgetUsd' | 'workspace'>): string[] {
  const tools = !request.workspace
    ? ['--tools', '']
    : request.workspace.mode === 'read'
      ? ['--tools', REVIEW_TOOLS]
      : ['--tools', CODING_TOOLS, '--permission-mode', 'acceptEdits'];
  return [
    '-p',
    '--output-format',
    'json',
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
    '--max-budget-usd',
    request.maxBudgetUsd,
  ];
}

export interface ClaudeCliTransportOptions {
  /** Executable path (`CLAUDE_CLI_PATH`); a bare name is resolved through PATH. */
  cliPath: string;
  /** Delay between SIGTERM and SIGKILL. */
  killGraceMs?: number;
  /** Source of the allowlisted variables (defaults to process.env). */
  envSource?: Record<string, string | undefined>;
  /** Parent directory for the per-call empty working directory. */
  tmpRoot?: string;
  /** Larger responses are a model_error; reading stops and the CLI is killed. Default 8 MB. */
  stdoutLimitBytes?: number;
}

const STDOUT_LIMIT_BYTES = 8 * 1024 * 1024;
const STDERR_KEEP = 4096;

export class ClaudeCliTransport implements ModelTransport {
  readonly name = 'claude-cli' as const;
  /** Bytes of stdout kept from the most recent call (diagnostics and tests). */
  lastStdoutBytes = 0;
  private readonly options: Required<Omit<ClaudeCliTransportOptions, 'envSource'>> & {
    envSource: Record<string, string | undefined>;
  };

  constructor(options: ClaudeCliTransportOptions) {
    this.options = {
      cliPath: options.cliPath,
      killGraceMs: options.killGraceMs ?? 5_000,
      stdoutLimitBytes: options.stdoutLimitBytes ?? STDOUT_LIMIT_BYTES,
      envSource: options.envSource ?? process.env,
      tmpRoot: options.tmpRoot ?? tmpdir(),
    };
  }

  async generate(request: GenerateRequest): Promise<GenerateResult> {
    if (request.signal.aborted) throw new TransportError('aborted', 'The run was stopped before the model call.');
    if (request.workspace) {
      // The caller owns the workspace (created before, deleted after the run); it is the CLI's only reachable directory.
      if (!path.isAbsolute(request.workspace.dir)) throw new TransportError('model_error', 'The workspace must be an absolute path.');
      const stdout = await this.spawnCli(request, request.workspace.dir);
      return { ...parseClaudeEnvelope(stdout), costSource: 'transport_reported' };
    }
    const cwd = await mkdtemp(path.join(this.options.tmpRoot, 'aico-run-'));
    try {
      const stdout = await this.spawnCli(request, cwd);
      return { ...parseClaudeEnvelope(stdout), costSource: 'transport_reported' };
    } finally {
      await rm(cwd, { recursive: true, force: true });
    }
  }

  private spawnCli(request: GenerateRequest, cwd: string): Promise<string> {
    return new Promise<string>((resolve, reject) => {
      const child = spawn(this.options.cliPath, buildClaudeArgs(request), {
        cwd,
        env: cliEnvironment(this.options.envSource),
        shell: false,
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      let stdout = '';
      let stderr = '';
      let stopReason: 'timeout' | 'aborted' | 'overflow' | null = null;
      let killTimer: NodeJS.Timeout | undefined;

      const stop = (reason: 'timeout' | 'aborted' | 'overflow') => {
        if (stopReason) return;
        stopReason = reason;
        child.kill('SIGTERM');
        killTimer = setTimeout(() => child.kill('SIGKILL'), this.options.killGraceMs);
      };
      const timeout = setTimeout(() => stop('timeout'), request.timeoutMs);
      const onAbort = () => stop('aborted');
      request.signal.addEventListener('abort', onAbort, { once: true });

      child.stdout.setEncoding('utf8');
      child.stderr.setEncoding('utf8');
      let stdoutBytes = 0;
      child.stdout.on('data', (chunk: string) => {
        // Once over the limit, discard everything else the process writes while it is being killed.
        if (stopReason === 'overflow') return;
        stdout += chunk;
        stdoutBytes += Buffer.byteLength(chunk);
        this.lastStdoutBytes = stdoutBytes;
        if (stdoutBytes > this.options.stdoutLimitBytes) {
          stdout = '';
          stop('overflow');
        }
      });
      child.stderr.on('data', (chunk: string) => {
        stderr = (stderr + chunk).slice(-STDERR_KEEP);
      });
      // The CLI may exit before reading stdin (e.g. bad flags); ignore EPIPE.
      child.stdin.on('error', () => undefined);
      child.stdin.end(request.prompt);

      let settled = false;
      const finish = (action: () => void) => {
        if (settled) return;
        settled = true;
        clearTimeout(timeout);
        clearTimeout(killTimer);
        request.signal.removeEventListener('abort', onAbort);
        action();
      };

      child.on('error', (error: NodeJS.ErrnoException) =>
        finish(() =>
          reject(
            new TransportError(
              'model_error',
              error.code === 'ENOENT' ? 'The model CLI was not found at the configured path.' : 'The model CLI could not be started.',
              { detail: `${error.code ?? ''} ${error.message}`.trim(), cause: error },
            ),
          ),
        ),
      );
      child.on('close', (code, signal) =>
        finish(() => {
          if (stopReason === 'timeout') {
            reject(new TransportError('timeout', 'The model call timed out.', { detail: stderr }));
          } else if (stopReason === 'aborted') {
            reject(new TransportError('aborted', 'The run was stopped during the model call.', { detail: stderr }));
          } else if (stopReason === 'overflow') {
            reject(new TransportError('model_error', 'The model CLI response was too large.'));
          } else if (code === 0 || stdout.trim().startsWith('{')) {
            // A non-zero exit can still carry an error envelope with usage worth recording.
            resolve(stdout);
          } else {
            reject(
              new TransportError('model_error', `The model CLI exited with ${code === null ? `signal ${signal}` : `code ${code}`}.`, {
                detail: stderr,
              }),
            );
          }
        }),
      );
    });
  }
}
