import type { Logger } from '@aico/observability';
import type { ClaimedJob, Orchestrator } from '@aico/orchestration';

export interface WorkerOptions {
  orchestrator: Orchestrator;
  concurrency: number;
  pollIntervalMs: number;
  logger: Logger;
  /** How long stop() waits for in-flight runs to wind down after aborting them. */
  stopTimeoutMs?: number;
}

/**
 * Poll loop: reap expired leases, claim up to the free concurrency, process each job in the background.
 * Sleeps for the poll interval when idle; a finished job wakes it early so follow-up tasks start promptly.
 */
export class Worker {
  private readonly options: WorkerOptions;
  private readonly shutdown = new AbortController();
  private readonly running = new Set<Promise<void>>();
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private healthy = false;

  constructor(options: WorkerOptions) {
    this.options = options;
  }

  get inFlight(): number {
    return this.running.size;
  }

  /** Ready once a poll has reached the database, and until stop() begins. */
  get ready(): boolean {
    return this.healthy && !this.shutdown.signal.aborted;
  }

  start(): void {
    if (this.loop) return;
    this.loop = this.run();
  }

  /** Stops claiming, aborts in-flight runs (their tasks go back in line) and waits for them to record that. */
  async stop(): Promise<void> {
    this.shutdown.abort();
    this.wake?.();
    await this.loop;
    const timeout = new Promise<void>((resolve) => setTimeout(resolve, this.options.stopTimeoutMs ?? 10_000).unref());
    await Promise.race([Promise.allSettled([...this.running]), timeout]);
  }

  private async run(): Promise<void> {
    const { orchestrator, concurrency, logger } = this.options;
    while (!this.shutdown.signal.aborted) {
      let claimed: ClaimedJob[] = [];
      try {
        await orchestrator.reapExpiredLeases();
        const free = concurrency - this.running.size;
        claimed = free > 0 ? await orchestrator.claim(free) : [];
        this.healthy = true;
      } catch (error) {
        this.healthy = false;
        logger.error({ err: error }, 'Poll failed');
      }
      for (const job of claimed) this.track(job);
      if (claimed.length === 0 || this.running.size >= concurrency) await this.sleep();
    }
  }

  private track(job: ClaimedJob): void {
    const { orchestrator, logger } = this.options;
    const task = orchestrator
      .process(job, this.shutdown.signal)
      .then((outcome) => logger.debug({ jobId: job.id, outcome }, 'Job processed'))
      .catch((error: unknown) => logger.error({ err: error, jobId: job.id }, 'Job failed; its lease will expire and it will be retried'))
      .finally(() => {
        this.running.delete(task);
        this.wake?.();
      });
    this.running.add(task);
  }

  private sleep(): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(done, this.options.pollIntervalMs);
      function done() {
        clearTimeout(timer);
        resolve();
      }
      this.wake = () => {
        this.wake = null;
        done();
      };
    });
  }
}
