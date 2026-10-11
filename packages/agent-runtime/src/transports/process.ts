import { spawn } from 'node:child_process';
import { TransportError } from '../types.ts';

/** REQ-54: at most this many bytes of one JSONL line are kept; a longer line is skipped (never buffered whole). */
export const MAX_LINE_BYTES = 1024 * 1024;
/** REQ-54: more stdout than this in one call is a model_error, and the process group is killed. */
export const MAX_STDOUT_BYTES = 64 * 1024 * 1024;
/** Diagnostics kept from a failed call (REQ-57): the last 4 KiB of stdout and of stderr. */
export const DIAGNOSTIC_TAIL_BYTES = 4096;

export type CliStopReason = 'timeout' | 'aborted' | 'overflow' | 'requested';

export interface CliRunOptions {
  cliPath: string;
  args: string[];
  cwd: string;
  env: Record<string, string>;
  stdin: string;
  timeoutMs: number;
  signal: AbortSignal;
  /** Delay between SIGTERM and SIGKILL to the process group. */
  killGraceMs: number;
  maxLineBytes?: number;
  maxStdoutBytes?: number;
  /**
   * Called with each complete stdout line (without the newline). Returning `'stop'` ends the call at once: the process
   * group is killed and the result has `stopReason: 'requested'` (Claude's `rejected` window report, §8.5 rule 1).
   */
  onLine(line: string): 'stop' | undefined;
  /** Bytes read so far (diagnostics and tests). */
  onBytes?(total: number): void;
  /** REQ-29: the user-safe message when the executable does not exist (not retryable, REQ-23). */
  notFoundMessage?: string;
  /**
   * Write `stdin` but leave the pipe open (a JSON-RPC server such as `codex app-server` exits at end of input before
   * answering). The call then ends by `'stop'`, the timeout or an abort, each of which kills the process group.
   */
  keepStdinOpen?: boolean;
}

export interface CliRunResult {
  code: number | null;
  signal: NodeJS.Signals | null;
  stopReason: CliStopReason | null;
  /** The last DIAGNOSTIC_TAIL_BYTES of stderr. */
  stderr: string;
  /** The last DIAGNOSTIC_TAIL_BYTES of stdout. */
  stdoutTail: string;
  stdoutBytes: number;
  /** Lines over the per-line cap that were skipped. */
  oversizedLines: number;
}

function tail(text: string): string {
  return text.length > DIAGNOSTIC_TAIL_BYTES ? text.slice(-DIAGNOSTIC_TAIL_BYTES) : text;
}

/**
 * Runs a model CLI without a shell as the leader of its own process group (REQ-22): a timeout, an abort, an overflow or
 * a requested stop sends SIGTERM to the whole group, then SIGKILL after the grace period, so no grandchild (a tool's
 * shell, a sub-process) outlives the call. When the leader exits, whatever is left of its group is killed too. stdout
 * is parsed line by line as it arrives, with a per-line and a total cap (REQ-54); only the caller's parsed state and a
 * small diagnostic tail are retained. A spawn failure rejects with a TransportError; everything else resolves.
 */
export function runCli(options: CliRunOptions): Promise<CliRunResult> {
  const maxLineBytes = options.maxLineBytes ?? MAX_LINE_BYTES;
  const maxStdoutBytes = options.maxStdoutBytes ?? MAX_STDOUT_BYTES;
  return new Promise<CliRunResult>((resolve, reject) => {
    const child = spawn(options.cliPath, options.args, {
      cwd: options.cwd,
      env: options.env,
      shell: false,
      detached: true,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
    let stopReason: CliStopReason | null = null;
    let killTimer: NodeJS.Timeout | undefined;
    let stderr = '';
    let stdoutTail = '';
    let stdoutBytes = 0;
    let oversizedLines = 0;
    // The current line as chunks (bytes counted), or null while skipping the rest of an oversized line.
    let pending: string[] | null = [];
    let pendingBytes = 0;

    const killGroup = (signal: NodeJS.Signals) => {
      if (child.pid === undefined) return;
      try {
        process.kill(-child.pid, signal);
      } catch {
        // The group is gone already.
      }
    };
    const stop = (reason: CliStopReason) => {
      if (stopReason) return;
      stopReason = reason;
      killGroup('SIGTERM');
      // Not cleared when the leader exits: a grandchild that ignores SIGTERM is still killed.
      killTimer = setTimeout(() => killGroup('SIGKILL'), options.killGraceMs);
      killTimer.unref();
    };
    const timeout = setTimeout(() => stop('timeout'), options.timeoutMs);
    const onAbort = () => stop('aborted');
    options.signal.addEventListener('abort', onAbort, { once: true });

    const emitLine = (line: string) => {
      if (stopReason) return;
      if (line.trim() === '') return;
      if (options.onLine(line) === 'stop') stop('requested');
    };

    child.stdout.setEncoding('utf8');
    child.stderr.setEncoding('utf8');
    child.stdout.on('data', (chunk: string) => {
      if (stopReason === 'overflow') return;
      const bytes = Buffer.byteLength(chunk);
      stdoutBytes += bytes;
      options.onBytes?.(stdoutBytes);
      stdoutTail = tail(stdoutTail + chunk);
      if (stdoutBytes > maxStdoutBytes) {
        pending = [];
        pendingBytes = 0;
        stop('overflow');
        return;
      }
      let rest = chunk;
      for (;;) {
        const newline = rest.indexOf('\n');
        const piece = newline === -1 ? rest : rest.slice(0, newline);
        if (pending !== null) {
          const pieceBytes = Buffer.byteLength(piece);
          if (pendingBytes + pieceBytes > maxLineBytes) {
            pending = null;
            pendingBytes = 0;
            oversizedLines++;
          } else {
            pending.push(piece);
            pendingBytes += pieceBytes;
          }
        }
        if (newline === -1) break;
        if (pending !== null) emitLine(pending.join(''));
        pending = [];
        pendingBytes = 0;
        rest = rest.slice(newline + 1);
      }
    });
    child.stderr.on('data', (chunk: string) => {
      stderr = tail(stderr + chunk);
    });
    // The CLI may exit before reading stdin (e.g. bad flags); ignore EPIPE.
    child.stdin.on('error', () => undefined);
    if (options.keepStdinOpen) child.stdin.write(options.stdin);
    else child.stdin.end(options.stdin);

    let settled = false;
    const finish = (action: () => void) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeout);
      options.signal.removeEventListener('abort', onAbort);
      action();
    };
    child.on('error', (error: NodeJS.ErrnoException) =>
      finish(() => {
        clearTimeout(killTimer);
        const missing = error.code === 'ENOENT';
        reject(
          new TransportError(
            'model_error',
            missing ? (options.notFoundMessage ?? 'The model CLI was not found on the worker host.') : 'The model CLI could not be started.',
            { detail: `${error.code ?? ''} ${error.message}`.trim(), retryable: !missing, cause: error },
          ),
        );
      }),
    );
    child.on('close', (code, signal) =>
      finish(() => {
        // A final line without a trailing newline.
        if (pending !== null && pending.length > 0 && stopReason !== 'overflow') emitLine(pending.join(''));
        // Whatever the leader left behind in its group is ended with it.
        killGroup('SIGKILL');
        resolve({ code, signal, stopReason, stderr, stdoutTail, stdoutBytes, oversizedLines });
      }),
    );
  });
}
