import type { ArtifactStore } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import type { Logger } from '@aico/observability';
import { AUDIT_ACTIONS } from '@aico/shared';
import { enqueueDeployJob, productionGate, readReleasePolicyOf, reserveEnvironmentSlot } from '../delivery-rules.ts';
import { describeError } from '../describe-error.ts';
import { type ClaimedDeployJob, claimDeployJobs, expiredLeaseJobIds, finishJob, lockJob, renewDeployLease, requeueJob } from '../queue.ts';
import { writePendingFinalReports } from '../release/report.ts';
import { type DeploymentOperations, hostnameOf } from './operations.ts';

/**
 * Phase 6 deployment lane (ADR 0017, REQ-79–REQ-82): manual and reconcile operations are `deploy` jobs on their own
 * queue, claimed by a second poll loop with its own concurrency, so a rollback starts within one poll interval even when
 * every run slot holds a coding run. Outside the run caps; not deferred by project pause (A-29). Also: the startup
 * reconcile and the health monitor.
 */

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;
/**
 * WORKER_DEPLOY_CONCURRENCY's default (F4): one slow operation (a deploy waiting for its health probe, up to a minute)
 * leaves a slot for a rollback or a stop, which the claim also takes first.
 */
export const DEFAULT_DEPLOY_CONCURRENCY = 2;
/** An environment busy with another operation: the job comes back this soon, its attempt refunded. */
export const ENVIRONMENT_BUSY_RETRY_MS = 5_000;

export interface DeploymentLaneOptions {
  prisma: PrismaClient;
  operations: DeploymentOperations;
  logger: Logger;
  queue: string;
  workerId: string;
  /** Operations at once (WORKER_DEPLOY_CONCURRENCY; default DEFAULT_DEPLOY_CONCURRENCY). */
  concurrency?: number;
  pollIntervalMs: number;
  maxRunningEnvironments: number;
  /** S6-3: WORKER_MAX_ENVIRONMENTS_PER_ORG (default the host's limit). */
  maxEnvironmentsPerOrganization?: number;
  leaseMs?: number;
  heartbeatMs?: number;
}

export class DeploymentLane {
  private readonly shutdown = new AbortController();
  private readonly running = new Set<Promise<unknown>>();
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private readonly leaseMs: number;
  private readonly concurrency: number;

  constructor(private readonly options: DeploymentLaneOptions) {
    this.leaseMs = options.leaseMs ?? 120_000;
    this.concurrency = options.concurrency ?? DEFAULT_DEPLOY_CONCURRENCY;
  }

  get inFlight(): number {
    return this.running.size;
  }

  start(): void {
    if (!this.loop) this.loop = this.run();
  }

  /** Stops claiming; an operation in flight finishes (bounded by the worker's exit cap, REQ-85). */
  async stop(timeoutMs = 15_000): Promise<void> {
    this.shutdown.abort();
    this.wake?.();
    await this.loop;
    await Promise.race([Promise.allSettled([...this.running]), new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
  }

  claim(limit: number): Promise<ClaimedDeployJob[]> {
    return claimDeployJobs(this.options.prisma, { queue: this.options.queue, workerId: this.options.workerId, limit, leaseMs: this.leaseMs });
  }

  /** Claims and processes due deploy jobs one at a time until none is due (tests and tooling). */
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
    while (!this.shutdown.signal.aborted) {
      let claimed: ClaimedDeployJob[] = [];
      try {
        await this.reapExpiredLeases();
        const free = this.concurrency - this.running.size;
        claimed = free > 0 ? await this.claim(free) : [];
      } catch (error) {
        this.options.logger.error({ err: describeError(error) }, 'Deployment poll failed');
      }
      for (const job of claimed) {
        const task = this.process(job)
          .catch((error: unknown) => this.options.logger.error({ err: describeError(error), jobId: job.id }, 'Deployment job failed'))
          .finally(() => {
            this.running.delete(task);
            this.wake?.();
          });
        this.running.add(task);
      }
      if (claimed.length === 0 || this.running.size >= this.concurrency) {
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

  /** One deploy job: re-check the request (window, freeze, capacity), then run its operation. */
  async process(job: ClaimedDeployJob): Promise<string> {
    const { prisma } = this.options;
    const finish = (status: 'done' | 'dead', error?: string) => prisma.$transaction((tx) => finishJob(tx, job.id, status, error), TX_OPTIONS);
    const deployment = await prisma.deployment.findUnique({ where: { id: job.deploymentId }, include: { environment: { select: { name: true, desiredState: true } } } });
    if (!deployment) {
      await finish('dead', 'Deployment not found');
      return 'missing';
    }
    if (deployment.status !== 'queued' && deployment.status !== 'waiting') {
      await finish('done');
      return 'skipped';
    }
    const production = deployment.environment.name === 'production';
    if (production && deployment.trigger === 'manual' && (deployment.action === 'deploy' || deployment.action === 'start')) {
      const gate = productionGate(await readReleasePolicyOf(prisma, deployment.organizationId), new Date());
      if (!gate.open) {
        // A-11, REQ-74: held while frozen (re-checked hourly) or until the next window; a policy change makes it due.
        await prisma.$transaction(async (tx) => {
          await tx.deployment.updateMany({ where: { id: deployment.id, status: { in: ['queued', 'waiting'] } }, data: { status: 'waiting', notBefore: gate.notBefore } });
          await requeueJob(tx, job.id, { delayMs: gate.notBefore ? Math.max(1_000, gate.notBefore.getTime() - Date.now()) : 60 * 60_000, refundAttempt: true });
        }, TX_OPTIONS);
        return 'waiting';
      }
    }
    if (deployment.status === 'waiting') await prisma.deployment.updateMany({ where: { id: deployment.id, status: 'waiting' }, data: { status: 'queued', notBefore: null } });
    if ((deployment.action === 'deploy' || deployment.action === 'start') && deployment.trigger !== 'reconcile' && deployment.environment.desiredState !== 'running') {
      const limits = { maxRunningEnvironments: this.options.maxRunningEnvironments, ...(this.options.maxEnvironmentsPerOrganization !== undefined ? { maxEnvironmentsPerOrganization: this.options.maxEnvironmentsPerOrganization } : {}) };
      const reserved = await prisma.$transaction((tx) => reserveEnvironmentSlot(tx, deployment.environmentId, limits), TX_OPTIONS);
      if (!reserved) {
        await prisma.deployment.updateMany({ where: { id: deployment.id, status: 'queued' }, data: { status: 'failed', failureDetail: 'capacity', finishedAt: new Date() } });
        await finish('done');
        return 'capacity';
      }
    }
    const heartbeat = setInterval(() => void renewDeployLease(prisma, job, this.leaseMs).catch(() => undefined), Math.max(1_000, Math.floor((this.options.heartbeatMs ?? this.leaseMs / 4))));
    try {
      // An operation in flight is not stopped by a shutdown (REQ-85): its own lease and reconcile cover a crash.
      const result = await this.options.operations.execute(deployment.id, { signal: new AbortController().signal, postSwitchCheck: production && deployment.action === 'deploy' });
      if (result.status === 'busy') {
        await prisma.$transaction((tx) => requeueJob(tx, job.id, { delayMs: ENVIRONMENT_BUSY_RETRY_MS, refundAttempt: true, lastError: 'The environment is busy' }), TX_OPTIONS);
        return 'busy';
      }
      await finish('done');
      return result.status;
    } finally {
      clearInterval(heartbeat);
    }
  }

  /**
   * Deploy jobs whose worker died (REQ-79): a running deployment fails `interrupted` (the next lease holder reconciles
   * the environment); a queued one is put back in line while attempts remain.
   */
  async reapExpiredLeases(limit = 20): Promise<number> {
    const { prisma } = this.options;
    let reaped = 0;
    for (const jobId of await expiredLeaseJobIds(prisma, this.options.queue, limit)) {
      const done = await prisma.$transaction(async (tx) => {
        const locked = await lockJob(tx, jobId);
        if (!locked || locked.status !== 'leased' || !locked.expired) return false;
        const job = await tx.job.findUniqueOrThrow({ where: { id: jobId }, select: { payload: true } });
        const deploymentId = (job.payload as { deploymentId?: string }).deploymentId;
        const deployment = deploymentId ? await tx.deployment.findUnique({ where: { id: deploymentId }, select: { id: true, status: true } }) : null;
        if (deployment?.status === 'running') {
          await tx.deployment.update({ where: { id: deployment.id }, data: { status: 'failed', failureDetail: 'interrupted', phase: null, finishedAt: new Date() } });
          await finishJob(tx, jobId, 'done', 'Lease expired while running');
        } else if (deployment?.status === 'queued' && locked.attempts < locked.maxAttempts) {
          await requeueJob(tx, jobId, { delayMs: ENVIRONMENT_BUSY_RETRY_MS, lastError: 'Lease expired' });
        } else {
          if (deployment && (deployment.status === 'queued' || deployment.status === 'waiting')) {
            await tx.deployment.update({ where: { id: deployment.id }, data: { status: 'failed', failureDetail: 'interrupted', finishedAt: new Date() } });
          }
          await finishJob(tx, jobId, 'dead', 'Lease expired on the last attempt');
        }
        return true;
      }, TX_OPTIONS);
      if (done) reaped++;
    }
    return reaped;
  }
}

/**
 * Worker startup reconcile (REQ-81, A-26): recreate missing networks and edges, rewrite every upstream from the
 * database, start a `reconcile` deployment of the current release where the environment should run but its pod is gone
 * or stopped, remove pods that are neither current nor previous anywhere, and fail deployments left running without a
 * live lease. The database is the source of truth. A stopped environment's edge stays stopped (F6), and images no
 * release needs any more are removed (F5).
 */
export async function reconcileEnvironments(input: { prisma: PrismaClient; operations: DeploymentOperations; logger: Logger; deployQueue: string }): Promise<{ started: number; removed: number; repaired: number }> {
  const { prisma, operations } = input;
  const runner = operations.runner;
  const result = { started: 0, removed: 0, repaired: 0 };
  // Deployments left running whose environment lease is gone or expired.
  const stale = await prisma.deployment.findMany({
    where: { status: 'running', environment: { OR: [{ leaseToken: null }, { leaseExpiresAt: { lt: new Date() } }] } },
    select: { id: true },
  });
  for (const row of stale) {
    await prisma.deployment.updateMany({ where: { id: row.id, status: 'running' }, data: { status: 'failed', failureDetail: 'interrupted', phase: null, finishedAt: new Date() } });
  }
  const envs = await prisma.environment.findMany({ where: { status: { not: 'empty' } } });
  const owned = await runner.listOwned();
  const keep = new Set(envs.flatMap((e) => [e.currentDeploymentId, e.previousDeploymentId]).filter((id): id is string => id !== null).map((id) => `aico-${id}`));
  for (const pod of owned.pods) {
    const busy = pod.deploymentId ? await prisma.deployment.count({ where: { id: pod.deploymentId, status: 'running' } }) : 0;
    if (!keep.has(pod.name) && busy === 0) {
      await runner.removePod(pod.name);
      result.removed++;
    }
  }
  for (const env of envs) {
    if (env.port === null) continue;
    const current = env.currentDeploymentId ? `aico-${env.currentDeploymentId}` : null;
    const state = current ? await runner.podState(current) : 'missing';
    const address = current && state === 'running' && env.desiredState === 'running' ? await runner.addressOf(current, env.id) : null;
    if (env.desiredState !== 'running') {
      // S6-9, F6: a stopped environment serves nothing. A stop that died before reaching Podman is finished here (unless
      // another holder's lease is live); its edge stays stopped until the next start runs it again on the same port.
      const leased = env.leaseToken !== null && env.leaseExpiresAt !== null && env.leaseExpiresAt > new Date();
      if (leased) continue;
      if (current && state === 'running') await runner.stopPod(current);
      await runner.switchUpstream({ environmentId: env.id, address: null });
      await runner.stopEdge(env.id);
      if (env.status === 'running' || env.status === 'deploying') {
        await prisma.environment.updateMany({
          where: { id: env.id, desiredState: 'stopped', status: { in: ['running', 'deploying'] } },
          data: { status: env.currentReleaseId ? 'stopped' : 'empty', health: 'unknown', consecutiveHealthFailures: 0 },
        });
        result.repaired++;
      }
      continue;
    }
    const ensured = await runner.ensureEnvironment({ environmentId: env.id, port: env.port, hostname: hostnameOf(env), upstream: address, environment: env.name });
    if (ensured.status === 'ok' && (ensured.recreated.edge || ensured.recreated.network)) result.repaired++;
    if (env.desiredState === 'running' && env.currentReleaseId && state !== 'running') {
      const active = await prisma.deployment.count({ where: { environmentId: env.id, status: { in: ['queued', 'running'] } } });
      if (active > 0) continue;
      await prisma.$transaction(async (tx) => {
        const deployment = await tx.deployment.create({
          data: { organizationId: env.organizationId, projectId: env.projectId, environmentId: env.id, releaseId: env.currentReleaseId, fromReleaseId: env.currentReleaseId, action: 'start', trigger: 'reconcile', status: 'queued' },
          select: { id: true },
        });
        await tx.auditLog.create({
          data: {
            organizationId: env.organizationId,
            actorUserId: null,
            action: AUDIT_ACTIONS.DEPLOYMENT_REQUESTED,
            targetType: 'deployment',
            targetId: deployment.id,
            metadata: { projectId: env.projectId, action: 'start', environment: env.name, environmentId: env.id, releaseId: env.currentReleaseId, trigger: 'reconcile', status: 'queued' },
          },
        });
        await enqueueDeployJob(tx, { organizationId: env.organizationId, projectId: env.projectId, deploymentId: deployment.id, queue: input.deployQueue });
      }, TX_OPTIONS);
      result.started++;
    }
  }
  const images = await operations.retainAll();
  if (result.started + result.removed + result.repaired + images > 0) input.logger.warn({ ...result, imagesRemoved: images }, 'Reconciled environments');
  return result;
}

/**
 * The health monitor (REQ-82, A-18, A-35): every interval, each running environment's edge is probed on 127.0.0.1 (2 s);
 * three failures in a row → `unhealthy`, a success → `healthy`. Health is written only on a change (plus the check time).
 * A dead edge is recreated once per interval. Also writes pending final release reports (REQ-93).
 */
export class HealthMonitor {
  private timer: NodeJS.Timeout | null = null;
  private current: Promise<void> | null = null;

  constructor(
    private readonly options: { prisma: PrismaClient; operations: DeploymentOperations; logger: Logger; intervalMs: number; store?: ArtifactStore; concurrency?: number },
  ) {}

  start(): void {
    if (this.timer) return;
    this.timer = setInterval(() => {
      if (this.current) return;
      this.current = this.tick()
        .catch((error: unknown) => this.options.logger.warn({ error: describeError(error) }, 'Health check failed'))
        .finally(() => {
          this.current = null;
        });
    }, this.options.intervalMs);
    this.timer.unref();
  }

  async stop(): Promise<void> {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    await this.current;
  }

  async tick(): Promise<void> {
    const { prisma, operations } = this.options;
    const envs = await prisma.environment.findMany({
      where: { desiredState: 'running', status: 'running', port: { not: null } },
      select: { id: true, projectId: true, name: true, port: true, health: true, consecutiveHealthFailures: true },
    });
    const queue = [...envs];
    const worker = async () => {
      for (let env = queue.shift(); env; env = queue.shift()) {
        const port = env.port as number;
        const hostname = hostnameOf(env);
        const edge = await operations.runner.inspectEdge(env.id).catch(() => ({ exists: true, running: true }));
        if ((!edge.exists || !edge.running) && operations.runner.recreateEdge) {
          const ok = await operations.runner.recreateEdge(env.id, port, hostname, env.name).catch(() => false);
          this.options.logger.warn({ environmentId: env.id, recreated: ok }, 'The environment edge was not running');
        }
        const probe = await operations.runner.probeEdge({ port, hostname, mode: 'health', timeoutMs: 2_000 }).catch(() => ({ ok: false }));
        const failures = probe.ok ? 0 : env.consecutiveHealthFailures + 1;
        const health = probe.ok ? 'healthy' : failures >= 3 ? 'unhealthy' : env.health === 'unknown' ? 'unknown' : env.health;
        await prisma.environment.updateMany({ where: { id: env.id, status: 'running' }, data: { healthCheckedAt: new Date(), consecutiveHealthFailures: failures, ...(health !== env.health ? { health } : {}) } });
      }
    };
    await Promise.all(Array.from({ length: Math.min(this.options.concurrency ?? 8, Math.max(1, envs.length)) }, worker));
    if (this.options.store) await writePendingFinalReports(prisma, this.options.store, { logger: this.options.logger }).catch(() => 0);
  }
}
