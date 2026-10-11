import { CappedLog, DEFAULT_LOG_CAP_BYTES } from './log.ts';
import { type AuditRunRequest, type AuditRunResult, type RuntimeInstallRequest, SandboxError, type SandboxRunner, type SandboxRunRequest, type SandboxRunResult, STEP_COMMANDS } from './types.ts';

/** A clean `npm audit --json` report (no advisories): the fake audit's default. */
export const CLEAN_AUDIT_REPORT = JSON.stringify({
  auditReportVersion: 2,
  vulnerabilities: {},
  metadata: { vulnerabilities: { info: 0, low: 0, moderate: 0, high: 0, critical: 0, total: 0 } },
});

/** What the fake audit does: print a report (default: clean), or fail as if the registry were unreachable. */
export type FakeAuditReply = { status: 'completed'; report?: string } | { status: 'error' };
export type FakeAuditResponder = (request: AuditRunRequest, index: number) => FakeAuditReply;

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
  /**
   * Holds a step until the returned promise settles (or the step's signal aborts): lets tests order concurrent runs
   * deterministically instead of relying on delays (a held step ignores `delayMs`). Return undefined to not hold it.
   */
  gate?: (request: SandboxRunRequest, index: number) => Promise<unknown> | undefined;
  /** Defaults to process.env.NODE_ENV; `production` is refused. */
  nodeEnv?: string;
  /** Phase 5: scripted dependency audits (default: a clean report). */
  audit?: FakeAuditResponder;
  /**
   * Phase 6: a passing `build` writes the template's outputs (`api/dist/server.js`, `web/dist/index.html`) into the
   * workspace, as a real build would, so the release image can be assembled. Default true.
   */
  buildOutputs?: boolean;
}

/**
 * The deterministic `fake` driver for unit tests and e2e: runs nothing, returns scripted results (passing by default).
 * Refused under NODE_ENV=production, so a deployment can never skip the real checks by configuration.
 */
export class FakeSandboxRunner implements SandboxRunner {
  readonly name = 'fake' as const;
  readonly requests: SandboxRunRequest[] = [];
  /** Audit requests, with the manifest files the scratch directory held when the audit ran (tests check the mount). */
  readonly audits: (AuditRunRequest & { files: string[] })[] = [];
  /** Runs whose containers were killed (killRun). */
  readonly killed: string[] = [];
  private readonly respond: FakeSandboxResponder;
  private readonly delayMs: number;
  private readonly gate: FakeSandboxOptions['gate'];
  private readonly auditRespond: FakeAuditResponder;
  private readonly buildOutputs: boolean;

  constructor(options: FakeSandboxOptions = {}) {
    if ((options.nodeEnv ?? process.env.NODE_ENV) === 'production') {
      throw new SandboxError('The fake sandbox runs no checks and is refused in production.');
    }
    this.respond = options.respond ?? (() => ({ status: 'passed' }));
    this.delayMs = options.delayMs ?? 0;
    this.gate = options.gate;
    this.auditRespond = options.audit ?? (() => ({ status: 'completed' }));
    this.buildOutputs = options.buildOutputs ?? true;
  }

  async audit(request: AuditRunRequest): Promise<AuditRunResult> {
    const { readdir } = await import('node:fs/promises');
    const list = async (dir: string, prefix = ''): Promise<string[]> => {
      const entries = await readdir(dir, { withFileTypes: true }).catch(() => []);
      const files: string[] = [];
      for (const entry of entries) {
        const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
        if (entry.isDirectory()) files.push(...(await list(`${dir}/${entry.name}`, rel)));
        else files.push(rel);
      }
      return files.sort();
    };
    const index = this.audits.length;
    this.audits.push({ ...request, files: await list(request.manifestDir) });
    const started = Date.now();
    if (request.signal.aborted) {
      return { status: 'error', report: Buffer.alloc(0), log: Buffer.from('[fake audit] stopped\n'), exitCode: null, durationMs: 0, summary: 'The audit was stopped.', aborted: true };
    }
    const reply = this.auditRespond(request, index);
    if (reply.status === 'error') {
      return { status: 'error', report: Buffer.alloc(0), log: Buffer.from('[fake audit] registry unreachable\n'), exitCode: 1, durationMs: Date.now() - started, summary: 'npm audit could not complete (exit 1).', aborted: false };
    }
    const report = Buffer.from(reply.report ?? CLEAN_AUDIT_REPORT);
    return { status: 'completed', report, log: report, exitCode: 0, durationMs: Date.now() - started, summary: 'npm audit finished (exit 0).', aborted: false };
  }

  /** Phase 6: the runtime install runs nothing (scripted like `build` by `respond`). */
  async runtimeInstall(request: RuntimeInstallRequest): Promise<SandboxRunResult> {
    return this.run({ step: 'build', workspaceDir: request.appDir, runId: request.runId, signal: request.signal, timeoutMs: request.timeoutMs });
  }

  async killRun(runId: string): Promise<void> {
    this.killed.push(runId);
  }

  async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
    const index = this.requests.length;
    this.requests.push(request);
    const started = Date.now();
    const command = STEP_COMMANDS[request.step].join(' ');
    const log = new CappedLog(DEFAULT_LOG_CAP_BYTES);
    const gate = this.gate?.(request, index);
    const aborted = await new Promise<boolean>((resolve) => {
      if (request.signal.aborted) return resolve(true);
      if (gate) {
        const onAbort = () => resolve(true);
        request.signal.addEventListener('abort', onAbort, { once: true });
        void gate.then(
          () => {
            request.signal.removeEventListener('abort', onAbort);
            resolve(false);
          },
          () => {
            request.signal.removeEventListener('abort', onAbort);
            resolve(false);
          },
        );
        return;
      }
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
        if (request.step === 'build' && this.buildOutputs) await writeBuildOutputs(request.workspaceDir);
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

/** What `npm run build` of the project template leaves behind (fake builds only). */
async function writeBuildOutputs(workspaceDir: string): Promise<void> {
  const { mkdir, writeFile, stat } = await import('node:fs/promises');
  const { join } = await import('node:path');
  if (!(await stat(workspaceDir).then((s) => s.isDirectory(), () => false))) return;
  for (const [file, content] of [
    ['api/dist/server.js', "// built by the fake sandbox\n"],
    ['web/dist/index.html', '<!doctype html><title>Project</title>\n'],
  ] as const) {
    const target = join(workspaceDir, file);
    if (await stat(target).then(() => true, () => false)) continue;
    await mkdir(join(target, '..'), { recursive: true });
    await writeFile(target, content);
  }
}
