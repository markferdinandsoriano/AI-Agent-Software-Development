import type { SandboxRunner, SandboxRunRequest, SandboxRunResult } from './types.ts';

/**
 * Caps concurrent steps across the worker (WORKER_SANDBOX_CONCURRENCY, REQ-31): each container takes up to 1 GB and
 * 2 CPUs. A waiting step whose signal aborts leaves the queue without running.
 */
export function limitSandboxConcurrency(runner: SandboxRunner, concurrency: number): SandboxRunner & { readonly active: number } {
  let active = 0;
  const waiting: (() => void)[] = [];
  const acquire = (signal: AbortSignal) =>
    new Promise<boolean>((resolve) => {
      if (active < concurrency) {
        active++;
        return resolve(true);
      }
      const grant = () => {
        signal.removeEventListener('abort', onAbort);
        active++;
        resolve(true);
      };
      const onAbort = () => {
        const i = waiting.indexOf(grant);
        if (i >= 0) waiting.splice(i, 1);
        resolve(false);
      };
      waiting.push(grant);
      signal.addEventListener('abort', onAbort, { once: true });
    });
  const release = () => {
    active--;
    waiting.shift()?.();
  };
  return {
    name: runner.name,
    get active() {
      return active;
    },
    async run(request: SandboxRunRequest): Promise<SandboxRunResult> {
      if (!(await acquire(request.signal))) {
        return { status: 'error', exitCode: null, durationMs: 0, log: Buffer.alloc(0), logTruncated: false, summary: 'The step was stopped while waiting for a sandbox.', aborted: true };
      }
      try {
        return await runner.run(request);
      } finally {
        release();
      }
    },
  };
}
