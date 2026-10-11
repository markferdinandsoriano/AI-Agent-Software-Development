import type { AuditRunRequest, AuditRunResult, RuntimeInstallRequest, SandboxRunner, SandboxRunRequest, SandboxRunResult } from './types.ts';

interface Waiter {
  priority: 'high' | 'normal';
  grant: () => void;
}

/**
 * Caps concurrent steps across the worker (WORKER_SANDBOX_CONCURRENCY, REQ-31): each container takes up to 1 GB and
 * 2 CPUs. Waiting steps of a run that holds its repository's merge lease (`priority: 'high'`) go first, so the lease
 * is not held while other runs' checks occupy every slot (P3). A waiting step whose signal aborts leaves the queue; a
 * step granted a slot gets only what is left of its time limit, and none at all if waiting used it up.
 */
export function limitSandboxConcurrency(runner: SandboxRunner, concurrency: number): SandboxRunner & { readonly active: number; readonly waiting: number } {
  let active = 0;
  const queue: Waiter[] = [];
  const acquire = (signal: AbortSignal, priority: 'high' | 'normal') =>
    new Promise<boolean>((resolve) => {
      if (active < concurrency && queue.length === 0) {
        active++;
        return resolve(true);
      }
      const waiter: Waiter = {
        priority,
        grant: () => {
          signal.removeEventListener('abort', onAbort);
          active++;
          resolve(true);
        },
      };
      const onAbort = () => {
        const i = queue.indexOf(waiter);
        if (i >= 0) queue.splice(i, 1);
        resolve(false);
      };
      // High priority waiters go before every normal one; FIFO within a priority.
      const firstNormal = queue.findIndex((w) => w.priority === 'normal');
      if (priority === 'high' && firstNormal >= 0) queue.splice(firstNormal, 0, waiter);
      else queue.push(waiter);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  const release = () => {
    active--;
    queue.shift()?.grant();
  };
  const empty = (status: SandboxRunResult['status'], summary: string, aborted: boolean, durationMs: number): SandboxRunResult => ({
    status,
    exitCode: null,
    durationMs,
    log: Buffer.alloc(0),
    logTruncated: false,
    summary,
    aborted,
  });
  return {
    name: runner.name,
    ...(runner.killRun ? { killRun: (runId: string) => runner.killRun?.(runId) ?? Promise.resolve() } : {}),
    // Phase 6: the runtime install takes a sandbox slot like any step.
    ...(runner.runtimeInstall
      ? {
          runtimeInstall: async (request: RuntimeInstallRequest) => {
            const queuedAt = Date.now();
            if (request.signal.aborted) return empty('error', 'The step was stopped before it started.', true, 0);
            if (!(await acquire(AbortSignal.any([request.signal, AbortSignal.timeout(Math.max(0, request.timeoutMs))]), 'normal'))) {
              return request.signal.aborted ? empty('error', 'The step was stopped while waiting for a sandbox.', true, Date.now() - queuedAt) : empty('error', 'No sandbox was free within the step limit; the step did not run.', false, Date.now() - queuedAt);
            }
            try {
              const remaining = request.timeoutMs - (Date.now() - queuedAt);
              if (remaining <= 0) return empty('error', 'No sandbox was free within the step limit; the step did not run.', false, Date.now() - queuedAt);
              return await (runner.runtimeInstall as NonNullable<SandboxRunner['runtimeInstall']>)({ ...request, timeoutMs: remaining });
            } finally {
              release();
            }
          },
        }
      : {}),
    get active() {
      return active;
    },
    get waiting() {
      return queue.length;
    },
    async audit(request: AuditRunRequest): Promise<AuditRunResult> {
      const queuedAt = Date.now();
      const failed = (summary: string, aborted: boolean): AuditRunResult => ({
        status: 'error',
        report: Buffer.alloc(0),
        log: Buffer.alloc(0),
        exitCode: null,
        durationMs: Date.now() - queuedAt,
        summary,
        aborted,
      });
      if (request.signal.aborted) return failed('The audit was stopped before it started.', true);
      const waitLimit = AbortSignal.timeout(Math.max(0, request.timeoutMs));
      if (!(await acquire(AbortSignal.any([request.signal, waitLimit]), 'normal'))) {
        return request.signal.aborted ? failed('The audit was stopped while waiting for a sandbox.', true) : failed('No sandbox was free within the audit limit.', false);
      }
      try {
        const remaining = request.timeoutMs - (Date.now() - queuedAt);
        if (remaining <= 0) return failed('No sandbox was free within the audit limit.', false);
        return await runner.audit({ ...request, timeoutMs: remaining });
      } finally {
        release();
      }
    },
    async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
      const queuedAt = Date.now();
      // An already stopped run never queues (CR-7).
      if (request.signal.aborted) return empty('error', 'The step was stopped before it started.', true, 0);
      const waitLimit = AbortSignal.timeout(Math.max(0, request.timeoutMs));
      if (!(await acquire(AbortSignal.any([request.signal, waitLimit]), request.priority ?? 'normal'))) {
        if (request.signal.aborted) return empty('error', 'The step was stopped while waiting for a sandbox.', true, Date.now() - queuedAt);
        return empty('error', 'No sandbox was free within the step limit; the step did not run.', false, Date.now() - queuedAt);
      }
      try {
        const remaining = request.timeoutMs - (Date.now() - queuedAt);
        // Not the agent's fault (CR-2): an infrastructure error (check_infrastructure, retryable, no corrective call).
        if (remaining <= 0) return empty('error', 'No sandbox was free within the step limit; the step did not run.', false, Date.now() - queuedAt);
        return await runner.run({ ...request, timeoutMs: remaining });
      } finally {
        release();
      }
    },
  };
}
