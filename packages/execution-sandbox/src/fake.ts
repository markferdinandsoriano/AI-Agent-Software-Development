import { CappedLog, DEFAULT_LOG_CAP_BYTES } from './log.ts';
import { SandboxError, type SandboxRunner, type SandboxRunRequest, type SandboxRunResult, STEP_COMMANDS } from './types.ts';

/** What the fake does for one step. `log` defaults to a one-line message. */
export type FakeSandboxReply =
  | { status: 'passed'; log?: string }
  | { status: 'failed'; exitCode?: number; log?: string }
  | { status: 'timed_out'; log?: string }
  | { status: 'error'; log?: string };

export type FakeSandboxResponder = (request: SandboxRunRequest, index: number) => FakeSandboxReply;

export interface FakeSandboxOptions {
  respond?: FakeSandboxResponder;
  /** Simulated duration of each step (lets e2e observe running checks, and cancel tests abort one). */
  delayMs?: number;
  /** Defaults to process.env.NODE_ENV; `production` is refused. */
  nodeEnv?: string;
}

/**
 * The deterministic `fake` driver for unit tests and e2e: runs nothing, returns scripted results (passing by default).
 * Refused under NODE_ENV=production, so a deployment can never skip the real checks by configuration.
 */
export class FakeSandboxRunner implements SandboxRunner {
  readonly name = 'fake' as const;
  readonly requests: SandboxRunRequest[] = [];
  private readonly respond: FakeSandboxResponder;
  private readonly delayMs: number;

  constructor(options: FakeSandboxOptions = {}) {
    if ((options.nodeEnv ?? process.env.NODE_ENV) === 'production') {
      throw new SandboxError('The fake sandbox runs no checks and is refused in production.');
    }
    this.respond = options.respond ?? (() => ({ status: 'passed' }));
    this.delayMs = options.delayMs ?? 0;
  }

  async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    const index = this.requests.length;
    this.requests.push(request);
    const started = Date.now();
    const command = STEP_COMMANDS[request.step].join(' ');
    const log = new CappedLog(DEFAULT_LOG_CAP_BYTES);
    const aborted = await new Promise<boolean>((resolve) => {
      if (request.signal.aborted) return resolve(true);
      const timer = setTimeout(() => {
        request.signal.removeEventListener('abort', onAbort);
        resolve(false);
      }, this.delayMs);
      const onAbort = () => {
        clearTimeout(timer);
        resolve(true);
      };
      request.signal.addEventListener('abort', onAbort, { once: true });
    });
    const done = (status: SandboxRunResult['status'], exitCode: number | null, summary: string, wasAborted = false): SandboxRunResult => ({
      status,
      exitCode,
      durationMs: Date.now() - started,
      log: log.toBuffer(),
      logTruncated: log.truncated,
      summary,
      aborted: wasAborted,
    });
    if (aborted) {
      log.write(`[fake sandbox] ${command} stopped\n`);
      return done('error', null, `${command} was stopped (the run was cancelled or the worker stopped).`, true);
    }
    const reply = this.respond(request, index);
    log.write(reply.log ?? `[fake sandbox] ${command}: ${reply.status}\n`);
    switch (reply.status) {
      case 'passed':
        return done('passed', 0, `${command} passed.`);
      case 'failed':
        return done('failed', reply.exitCode ?? 1, `${command} exited with code ${reply.exitCode ?? 1}.`);
      case 'timed_out':
        return done('timed_out', null, `${command} ran longer than ${Math.round(request.timeoutMs / 1000)} s and was stopped.`);
      case 'error':
        return done('error', null, `The sandbox could not run ${command}.`);
    }
  }
}
