import { spawn } from 'node:child_process';
import { tmpdir } from 'node:os';

/** Commits made by the orchestrator (agents never commit; ADR 0011). */
export const BOT_NAME = 'AI Company Bot';
export const BOT_EMAIL = 'bot@ai-company.invalid';

export type GitProtocol = 'file' | 'https';

export class GitError extends Error {
  /**
   * git's stderr, capped. Never shown to users; may name local paths or quote repository content. Not enumerable, so
   * structured loggers that copy an error's own properties never write it (S-Sug3).
   */
  declare readonly stderr: string;

  constructor(
    message: string,
    readonly exitCode: number | null,
    stderr: string,
  ) {
    super(message);
    this.name = 'GitError';
    Object.defineProperty(this, 'stderr', { value: stderr, enumerable: false });
  }
}

export interface GitOptions {
  /** The repository's git directory (kept outside the agent workspace, REQ-15). */
  gitDir?: string;
  /** The checkout (the agent workspace). */
  workTree?: string;
  /** Working directory of the process (defaults to the work tree, else the OS temp dir). */
  cwd?: string;
  /** Which transport this call may use; every other protocol is refused (`protocol.allow=never`). */
  protocol?: GitProtocol;
  /**
   * Run hooks? Only `push` to the local provider needs the remote's `pre-receive` to run, and `-c` settings are
   * inherited by the receiving side; our own git dirs have no hooks (init.templateDir is empty). Default false:
   * `core.hooksPath=/dev/null`.
   */
  remoteHooks?: boolean;
  /** Extra environment (the GitHub driver's GIT_CONFIG_* auth header). Never logged. */
  env?: Record<string, string>;
  input?: string | Buffer;
  signal?: AbortSignal;
  timeoutMs?: number;
  /** Exit codes that are not errors (e.g. 1 for `merge-tree` with conflicts). */
  okCodes?: number[];
}

export interface GitResult {
  stdout: Buffer;
  stderr: string;
  exitCode: number;
}

const STDERR_KEEP = 4096;
const STDOUT_LIMIT = 64 * 1024 * 1024;

/**
 * The `-c` settings every invocation gets (A-12): no hooks, no fsmonitor (both would run programs named by repository
 * config), only the one transport this call needs, a fixed identity, and no signing or credential helpers.
 */
export function hardeningConfig(options: Pick<GitOptions, 'protocol' | 'remoteHooks'>): string[] {
  const settings = [
    ...(options.remoteHooks ? [] : ['core.hooksPath=/dev/null']),
    'core.fsmonitor=false',
    'core.untrackedCache=false',
    'core.autocrlf=false',
    'core.symlinks=true',
    'core.quotePath=false',
    'protocol.allow=never',
    ...(options.protocol ? [`protocol.${options.protocol}.allow=always`] : []),
    'credential.helper=',
    'commit.gpgSign=false',
    'tag.gpgSign=false',
    'init.defaultBranch=main',
    'init.templateDir=',
    'advice.detachedHead=false',
    'gc.auto=0',
    'maintenance.auto=false',
    `user.name=${BOT_NAME}`,
    `user.email=${BOT_EMAIL}`,
  ];
  return settings.flatMap((setting) => ['-c', setting]);
}

/** A fixed environment: no system or global config (no user aliases, drivers or helpers), no prompts. */
export function gitEnvironment(extra: Record<string, string> = {}, source: Record<string, string | undefined> = process.env): Record<string, string> {
  return {
    PATH: source.PATH ?? '/usr/bin:/bin',
    HOME: tmpdir(),
    LANG: 'C',
    LC_ALL: 'C',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_TERMINAL_PROMPT: '0',
    GIT_ASKPASS: '/bin/false',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_AUTHOR_NAME: BOT_NAME,
    GIT_AUTHOR_EMAIL: BOT_EMAIL,
    GIT_COMMITTER_NAME: BOT_NAME,
    GIT_COMMITTER_EMAIL: BOT_EMAIL,
    ...extra,
  };
}

/** Runs git with an argument array (never a shell). Throws GitError on a non-zero exit (unless in `okCodes`). */
export function git(args: readonly string[], options: GitOptions = {}): Promise<GitResult> {
  const argv = [
    ...hardeningConfig(options),
    ...(options.gitDir ? [`--git-dir=${options.gitDir}`] : []),
    ...(options.workTree ? [`--work-tree=${options.workTree}`] : []),
    ...args,
  ];
  return new Promise<GitResult>((resolve, reject) => {
    if (options.signal?.aborted) return reject(new GitError('git was stopped before it started.', null, ''));
    const child = spawn('git', argv, {
      cwd: options.cwd ?? options.workTree ?? tmpdir(),
      env: gitEnvironment(options.env),
      shell: false,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    const out: Buffer[] = [];
    let outBytes = 0;
    let stderr = '';
    let killed: 'timeout' | 'aborted' | 'overflow' | null = null;
    const kill = (reason: typeof killed) => {
      if (killed) return;
      killed = reason;
      child.kill('SIGKILL');
    };
    const timer = options.timeoutMs ? setTimeout(() => kill('timeout'), options.timeoutMs) : undefined;
    const onAbort = () => kill('aborted');
    options.signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (chunk: Buffer) => {
      outBytes += chunk.length;
      if (outBytes > STDOUT_LIMIT) return kill('overflow');
      out.push(chunk);
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr = (stderr + chunk.toString('utf8')).slice(-STDERR_KEEP);
    });
    child.stdin.on('error', () => undefined);
    child.stdin.end(options.input ?? '');
    child.on('error', (error) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      reject(new GitError(`git could not be started (${(error as NodeJS.ErrnoException).code ?? 'error'}).`, null, ''));
    });
    child.on('close', (code) => {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', onAbort);
      if (killed) return reject(new GitError(`git ${args[0] ?? ''} was ${killed === 'timeout' ? 'stopped after its time limit' : killed === 'aborted' ? 'stopped' : 'stopped (output too large)'}.`, null, stderr));
      const exitCode = code ?? -1;
      if (exitCode !== 0 && !(options.okCodes ?? []).includes(exitCode)) {
        return reject(new GitError(`git ${args[0] ?? ''} failed (exit ${exitCode}).`, exitCode, stderr));
      }
      resolve({ stdout: Buffer.concat(out), stderr, exitCode });
    });
  });
}

/** stdout as trimmed text. */
export async function gitText(args: readonly string[], options: GitOptions = {}): Promise<string> {
  return (await git(args, options)).stdout.toString('utf8').trim();
}

export const SHA_PATTERN = /^[0-9a-f]{40}$/;
