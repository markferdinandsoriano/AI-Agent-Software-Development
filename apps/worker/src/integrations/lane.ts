import type { PrismaClient } from '@aico/database';
import {
  backoffMs,
  type ClaimedIntegrationJob,
  claimIntegrationJobs,
  enqueueIntegrationJob,
  expiredLeaseJobIds,
  finishJob,
  INTEGRATION_TIMEOUT_MAX_ATTEMPTS,
  type IntegrationJob,
  IntegrationQueueError,
  type IntegrationJobKind,
  lockJob,
  renewJobLease,
  requeueJob,
} from '@aico/orchestration';
import type { McpStatusDetail } from '@aico/shared';
import { failBoardJob, runBoardSync, runItemDetails } from './board-sync.ts';
import { type IntegrationsContext, type JobResult, type JobRun, TX_OPTIONS } from './context.ts';
import { classifyFailure, DeadlineError, StaleConnectionError } from './failures.ts';
import { failConnection, runOAuthDiscover, runOAuthExchange, runSyncTools } from './jobs.ts';

/**
 * The integrations lane (ADR 0019, REQ-42): its own queue and claim loop, so MCP and OAuth traffic never takes a run
 * slot or delays a deployment. Each job has a deadline (120 s) shorter than its lease (180 s), and the lease is renewed
 * while it runs; expired leases of the queue are reaped (C-10). `auth`, `blocked_address` and `protocol` failures (and
 * an unreadable credential or a refused refresh) are dead at once; `timeout` gets two attempts (S1); others retry with
 * backoff up to the job's attempts. The claim is fair across tenants: one leased job per organization, sign-in steps
 * first (S1, claimIntegrationJobs).
 * A job whose connection changed its credential meanwhile discards its result and queues itself again (A-11).
 * Hourly, connected connections not checked for 24 h get a tool sync (REQ-16).
 */

export const INTEGRATION_LEASE_MS = 180_000;
export const INTEGRATION_DEADLINE_MS = 120_000;
const DAY_MS = 24 * 60 * 60_000;
/** How long a job past its deadline is awaited for a write already under way: a write transaction's timeout. */
const LATE_WRITE_GRACE_MS = TX_OPTIONS.timeout;

type Handler = (ctx: IntegrationsContext, run: JobRun) => Promise<JobResult>;
const HANDLERS: Record<IntegrationJobKind, Handler> = {
  mcp_sync_tools: runSyncTools,
  mcp_oauth_discover: runOAuthDiscover,
  mcp_oauth_exchange: runOAuthExchange,
  board_sync: runBoardSync,
  item_details: runItemDetails,
};

export interface IntegrationsLaneOptions {
  context: IntegrationsContext;
  workerId: string;
  /** WORKER_INTEGRATIONS_CONCURRENCY. */
  concurrency: number;
  pollIntervalMs: number;
  leaseMs?: number;
  deadlineMs?: number;
  heartbeatMs?: number;
  /** How often the daily re-check runs (default hourly). */
  recheckEveryMs?: number;
}

export type ProcessOutcome = 'done' | 'retry' | 'dead' | 'stale' | 'lost';

export class IntegrationsLane {
  private readonly shutdown = new AbortController();
  private readonly running = new Map<string, { promise: Promise<unknown>; claimed: ClaimedIntegrationJob; abort: AbortController }>();
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private lastRecheck = 0;
  private readonly leaseMs: number;
  private readonly deadlineMs: number;

  constructor(private readonly options: IntegrationsLaneOptions) {
    this.leaseMs = options.leaseMs ?? INTEGRATION_LEASE_MS;
    this.deadlineMs = Math.min(options.deadlineMs ?? INTEGRATION_DEADLINE_MS, this.leaseMs);
  }

  private get prisma(): PrismaClient {
    return this.options.context.prisma;
  }

  get inFlight(): number {
    return this.running.size;
  }

  start(): void {
    if (!this.loop) this.loop = this.run();
  }

  /**
   * Stops claiming and waits for jobs in flight up to `timeoutMs`; jobs still running then are put back in line with
   * their attempt refunded (their late writes are refused by the deadline check).
   */
  async stop(timeoutMs = 15_000): Promise<void> {
    this.shutdown.abort();
    this.wake?.();
    await this.loop;
    await Promise.race([Promise.allSettled([...this.running.values()].map((entry) => entry.promise)), new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
    for (const { claimed, abort } of this.running.values()) {
      abort.abort();
      await this.settle(claimed, (tx) => requeueJob(tx, claimed.id, { delayMs: 0, refundAttempt: true, lastError: 'Worker stopped' })).catch(() => undefined);
    }
  }

  claim(limit: number): Promise<ClaimedIntegrationJob[]> {
    return claimIntegrationJobs(this.prisma, { queue: this.options.context.queue, workerId: this.options.workerId, limit, leaseMs: this.leaseMs });
  }

  /** Claims and processes due jobs one at a time until none is due (tests and tooling). */
  async drain(max = 50): Promise<number> {
    let n = 0;
    while (n < max) {
      await this.reapExpiredLeases();
      const [job] = await this.claim(1);
      if (!job) break;
      await this.process(job);
      n++;
    }
    return n;
  }

  private async run(): Promise<void> {
    const { logger } = this.options.context;
    while (!this.shutdown.signal.aborted) {
      let claimed: ClaimedIntegrationJob[] = [];
      try {
        await this.reapExpiredLeases();
        if (Date.now() - this.lastRecheck >= (this.options.recheckEveryMs ?? 60 * 60_000)) {
          this.lastRecheck = Date.now();
          await this.queueDailyRechecks();
        }
        const free = this.options.concurrency - this.running.size;
        claimed = free > 0 ? await this.claim(free) : [];
      } catch (error) {
        logger.error({ err: errorName(error) }, 'Integrations poll failed');
      }
      for (const job of claimed) {
        const abort = new AbortController();
        const promise = this.process(job, abort)
          .catch((error: unknown) => logger.error({ err: errorName(error), jobId: job.id }, 'Integration job failed'))
          .finally(() => {
            this.running.delete(job.id);
            this.wake?.();
          });
        this.running.set(job.id, { promise, claimed: job, abort });
      }
      if (claimed.length === 0 || this.running.size >= this.options.concurrency) {
        await new Promise<void>((resolve) => {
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
  }

  /** Runs one claimed job to an outcome: done, retried, dead, or re-queued because its connection changed. */
  async process(claimed: ClaimedIntegrationJob, abort = new AbortController()): Promise<ProcessOutcome> {
    const { context } = this.options;
    const started = Date.now();
    const run: JobRun = { claimed, signal: abort.signal, revision: null };
    const heartbeat = setInterval(
      () => void this.renew(claimed),
      Math.max(1_000, this.options.heartbeatMs ?? Math.floor(this.leaseMs / 4)),
    );
    let deadlineTimer: NodeJS.Timeout | undefined;
    const deadline = new Promise<never>((_, reject) => {
      deadlineTimer = setTimeout(() => {
        abort.abort();
        reject(new DeadlineError());
      }, this.deadlineMs);
    });
    const log = (outcome: string, extra: Record<string, unknown> = {}) =>
      context.logger.info(
        { jobId: claimed.id, kind: claimed.job.kind, organizationId: claimed.organizationId, connectionId: claimed.job.connectionId, boardId: boardIdOf(claimed.job), outcome, durationMs: Date.now() - started, ...extra },
        'Integration job finished',
      );
    try {
      const result = await this.runHandler(run, deadline);
      const held = await this.settle(claimed, (tx) => finishJob(tx, claimed.id, 'done'));
      log(result.outcome, result.counts ?? {});
      return held ? 'done' : 'lost';
    } catch (error) {
      if (error instanceof StaleConnectionError) {
        // The credential changed meanwhile: this result is discarded and the job runs again on the new credential
        // (the API's enqueue saw this job pending and added none).
        const held = await this.settle(claimed, async (tx) => {
          await finishJob(tx, claimed.id, 'done', 'Credential changed while running');
          const exists = await tx.mcpConnection.findFirst({ where: { id: claimed.job.connectionId, organizationId: claimed.organizationId, status: { not: 'disabled' } }, select: { id: true } });
          // Only "the connection or board is gone" is expected here; any other error (a database error aborts this
          // transaction) propagates.
          if (exists) {
            await enqueueIntegrationJob(tx, { organizationId: claimed.organizationId, queue: context.queue, job: claimed.job, excludeJobId: claimed.id }).catch((error: unknown) => {
              if (!(error instanceof IntegrationQueueError)) throw error;
            });
          }
        });
        log('stale');
        return held ? 'stale' : 'lost';
      }
      const failure = classifyFailure(error);
      const lastError = `${claimed.job.kind}: ${failure.code}`;
      // S1: a server that does not answer gets two attempts, not three (each one holds a slot for the whole deadline).
      const maxAttempts = failure.code === 'timeout' ? Math.min(claimed.maxAttempts, INTEGRATION_TIMEOUT_MAX_ATTEMPTS) : claimed.maxAttempts;
      if (failure.retryable && claimed.attempts < maxAttempts) {
        const held = await this.settle(claimed, (tx) => requeueJob(tx, claimed.id, { delayMs: backoffMs(claimed.attempts), lastError }));
        log('retry', { code: failure.code, attempt: claimed.attempts });
        return held ? 'retry' : 'lost';
      }
      const held = await this.settle(claimed, (tx) => finishJob(tx, claimed.id, 'dead', lastError));
      if (held) await this.failTerminally(run, failure.code);
      log('dead', { code: failure.code, attempt: claimed.attempts });
      return held ? 'dead' : 'lost';
    } finally {
      clearInterval(heartbeat);
      clearTimeout(deadlineTimer);
      abort.abort();
    }
  }

  /** The heartbeat: extends the lease; a lost lease or a failed renewal is logged (ids only, no secrets). */
  private async renew(claimed: ClaimedIntegrationJob): Promise<void> {
    const fields = { jobId: claimed.id, kind: claimed.job.kind, organizationId: claimed.organizationId, connectionId: claimed.job.connectionId };
    try {
      if (!(await renewJobLease(this.prisma, claimed, this.leaseMs))) this.options.context.logger.warn(fields, 'Integration job lease lost');
    } catch (error) {
      this.options.context.logger.warn({ ...fields, err: errorName(error) }, 'Integration job lease renewal failed');
    }
  }

  /**
   * The handler's result, or DeadlineError. When the deadline wins the race, the handler is aborted but may already be
   * inside its final write transaction (past its last deadline check): its outcome is awaited for at most
   * LATE_WRITE_GRACE_MS (a write transaction's own timeout), and a handler that then succeeds counts as done, so a
   * `timeout` failure is never recorded over data that synced. The job keeps its slot while it is awaited.
   */
  private async runHandler(run: JobRun, deadline: Promise<never>): Promise<JobResult> {
    const handler = HANDLERS[run.claimed.job.kind](this.options.context, run);
    try {
      return await Promise.race([handler, deadline]);
    } catch (error) {
      if (!(error instanceof DeadlineError)) throw error;
      let grace: NodeJS.Timeout | undefined;
      const late = await Promise.race([
        handler.then(
          (result) => ({ result }),
          () => null,
        ),
        new Promise<null>((resolve) => {
          grace = setTimeout(() => resolve(null), LATE_WRITE_GRACE_MS);
        }),
      ]).finally(() => clearTimeout(grace));
      if (late) return late.result;
      throw error;
    }
  }

  /** Runs `write` on the job row only while this lane still holds its lease; false when the lease was lost. */
  private async settle(claimed: ClaimedIntegrationJob, write: (tx: Parameters<Parameters<PrismaClient['$transaction']>[0]>[0]) => Promise<unknown>): Promise<boolean> {
    return this.prisma.$transaction(async (tx) => {
      const locked = await lockJob(tx, claimed.id);
      if (!locked || locked.status !== 'leased' || locked.leaseToken !== claimed.leaseToken) return false;
      await write(tx);
      return true;
    }, TX_OPTIONS);
  }

  private async failTerminally(run: JobRun, code: McpStatusDetail): Promise<void> {
    try {
      const kind = run.claimed.job.kind;
      if (kind === 'board_sync' || kind === 'item_details') await failBoardJob(this.options.context, run, code);
      else await failConnection(this.options.context, run, code);
    } catch (error) {
      this.options.context.logger.error({ err: errorName(error), jobId: run.claimed.id }, 'Could not record an integration failure');
    }
  }

  /** Jobs whose worker died (REQ-42): back in line while attempts remain, else dead with a `timeout` status. */
  async reapExpiredLeases(limit = 20): Promise<number> {
    let reaped = 0;
    for (const jobId of await expiredLeaseJobIds(this.prisma, this.options.context.queue, limit)) {
      const dead = await this.prisma.$transaction(async (tx) => {
        const locked = await lockJob(tx, jobId);
        if (!locked || locked.status !== 'leased' || !locked.expired) return null;
        if (locked.attempts < locked.maxAttempts) {
          await requeueJob(tx, jobId, { delayMs: backoffMs(locked.attempts), lastError: 'Lease expired' });
          return null;
        }
        await finishJob(tx, jobId, 'dead', 'Lease expired on the last attempt');
        return tx.job.findUnique({ where: { id: jobId }, select: { id: true, organizationId: true, queue: true, kind: true, payload: true, attempts: true, maxAttempts: true } });
      }, TX_OPTIONS);
      reaped++;
      if (!dead) continue;
      const job = jobOf(dead.kind, dead.payload);
      if (job) {
        await this.failTerminally(
          { claimed: { id: dead.id, organizationId: dead.organizationId, queue: dead.queue, leaseToken: '', attempts: dead.attempts, maxAttempts: dead.maxAttempts, job }, signal: new AbortController().signal, revision: null },
          'timeout',
        );
      }
    }
    return reaped;
  }

  /** REQ-16: one tool sync for each connected connection not checked for 24 hours (pending ones are not doubled). */
  async queueDailyRechecks(now = new Date(), limit = 200): Promise<number> {
    const stale = await this.prisma.mcpConnection.findMany({
      where: { status: 'connected', lastCheckedAt: { lt: new Date(now.getTime() - DAY_MS) } },
      select: { id: true, organizationId: true },
      orderBy: { lastCheckedAt: 'asc' },
      take: limit,
    });
    let queued = 0;
    for (const conn of stale) {
      const { enqueued } = await this.prisma.$transaction(
        (tx) => enqueueIntegrationJob(tx, { organizationId: conn.organizationId, queue: this.options.context.queue, job: { kind: 'mcp_sync_tools', connectionId: conn.id } }),
        TX_OPTIONS,
      );
      if (enqueued) queued++;
    }
    return queued;
  }
}

function boardIdOf(job: IntegrationJob): string | null {
  return job.kind === 'board_sync' || job.kind === 'item_details' ? job.boardId : null;
}

function jobOf(kind: string, payload: unknown): IntegrationJob | null {
  const value = (payload ?? {}) as { connectionId?: unknown; boardId?: unknown; requestId?: unknown };
  if (typeof value.connectionId !== 'string') return null;
  if (kind === 'board_sync') return { kind, connectionId: value.connectionId, boardId: typeof value.boardId === 'string' ? value.boardId : null };
  if (kind === 'item_details') {
    return typeof value.boardId === 'string' && typeof value.requestId === 'string' ? { kind, connectionId: value.connectionId, boardId: value.boardId, requestId: value.requestId } : null;
  }
  if (kind === 'mcp_sync_tools' || kind === 'mcp_oauth_discover' || kind === 'mcp_oauth_exchange') return { kind, connectionId: value.connectionId };
  return null;
}

/** Only the error's class name is logged: messages of network errors can carry URLs. */
function errorName(error: unknown): string {
  return error instanceof Error ? error.name : 'unknown';
}
