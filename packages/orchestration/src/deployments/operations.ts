import { randomUUID } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { type ArtifactStore, phase6StorageKey } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import { CappedLog, canBindLoopback, DeployError, type DeploymentRunner, type ProbeFailure, readSmokeResults, type SmokeResult } from '@aico/execution-sandbox';
import { type Logger } from '@aico/observability';
import { AUDIT_ACTIONS, DEPLOYMENT_LOG_MAX_BYTES, type DeploymentFailureDetail, type DeploymentPhase, type EnvironmentName, environmentHostname } from '@aico/shared';
import { describeError } from '../describe-error.ts';
import { releaseEnvironmentSlot } from '../delivery-rules.ts';

/**
 * Phase 6 deployment operations (ADR 0015, REQ-42–REQ-47): deploy, rollback, stop and start of one environment, shared
 * by the release pipeline and the deployment lane. One operation per environment at a time (a database lease like the
 * merge lease); the database is the source of truth and Podman is made to match it. Every step is a short transaction;
 * no podman call runs inside one. The switch commits the environment's pointers first and writes the edge's upstream
 * file second, so a crash in between is repaired by the next lease holder (or the startup reconcile).
 */

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;
export const SMOKE_RESULTS_MAX_BYTES = 64 * 1024;

export interface DeploymentRuntimeOptions {
  runner: DeploymentRunner;
  portRange: { from: number; to: number };
  /** WORKER_RESERVED_PORTS: never allocated. */
  reservedPorts?: readonly number[];
  /** The bind test of a candidate port (default: really binds 127.0.0.1; the fake driver passes `async () => true`). */
  canBind?: (port: number) => Promise<boolean>;
  maxRunningEnvironments: number;
  /** S6-3: WORKER_MAX_ENVIRONMENTS_PER_ORG (default the host's limit). */
  maxEnvironmentsPerOrganization?: number;
  /** WORKER_RELEASE_IMAGE_RETENTION: newest releases per project whose images are kept (besides current and previous). */
  imageRetention: number;
  /** Startup budget of the health probe (default 60 s). */
  healthTimeoutMs?: number;
  /** Platform probes and the post-switch check (default 15 s). */
  probeTimeoutMs?: number;
  /**
   * Drain before the old pod stops (default 2 s, F3): requests the edge already sent to the old pod finish (the edge reads
   * the upstream per request, so new ones go to the new pod at once). With an init as PID 1 the stop itself takes
   * milliseconds, so the old pod no longer serves for drain + the 5 s stop timeout.
   */
  drainMs?: number;
  /** Environment lease (default 120 s), renewed every third. */
  leaseMs?: number;
  /** Crash simulation (tests, REQ-125): a hook that throws ends the operation as a crash would (no cleanup). */
  hooks?: {
    beforeSwitch?: (deploymentId: string) => Promise<void>;
    afterSwitchCommit?: (deploymentId: string) => Promise<void>;
    afterUpstreamWrite?: (deploymentId: string) => Promise<void>;
    /** Stop, after its transaction committed (desiredState stopped, the row running) and before the pod is touched (S6-9). */
    beforeStopPod?: (deploymentId: string) => Promise<void>;
  };
}

/** Thrown by a test hook to simulate a worker that died mid-operation (no cleanup runs). */
export class SimulatedCrash extends Error {
  constructor() {
    super('simulated crash');
    this.name = 'SimulatedCrash';
  }
}

export interface SmokeOutcome {
  result: SmokeResult;
  /** `.aico/smoke-results.json` when it was a regular file of at most 64 KB (untrusted; Zod-validated by the caller). */
  resultsBytes: Buffer | null;
}

export type OperationResult =
  | { status: 'succeeded'; smoke: SmokeOutcome | null }
  | { status: 'failed'; detail: DeploymentFailureDetail | null; failures: ProbeFailure[]; smoke: SmokeOutcome | null; infrastructure: boolean; message: string }
  | { status: 'rolled_back' }
  /** Another operation holds the environment's lease (the lane requeues; the pipeline waits). */
  | { status: 'busy' }
  /** Stopped by the caller's signal (cancel or shutdown) before the switch; the environment is unchanged. */
  | { status: 'cancelled' };

export interface OperationContext {
  signal: AbortSignal;
  /** The release run that owns this operation (probe and smoke containers are swept with it). */
  runId?: string | null;
  /** Staging verification: run the smoke tests against the new deployment (template v4: read-only workspace, F1). */
  smoke?: { workspaceDir: string; resultsDir: string; timeoutMs: number } | null;
  /** Production deploys: probe through the edge after the switch and switch back on failure (REQ-43). */
  postSwitchCheck?: boolean;
  /** Pipeline events (`deployment.started`, `deployment.switched`, `deployment.finished`). */
  emit?: (type: 'deployment.started' | 'deployment.switched' | 'deployment.finished', payload: Record<string, unknown>) => void;
}

class OperationFailure extends Error {
  constructor(
    readonly detail: DeploymentFailureDetail | null,
    message: string,
    readonly infrastructure: boolean,
    readonly failures: ProbeFailure[] = [],
  ) {
    super(message);
  }
}

const podOf = (deploymentId: string | null) => (deploymentId ? `aico-${deploymentId}` : null);
/** The environment's own hostname (S6-2): the only Host its edge serves, and what host probes send. */
export const hostnameOf = (env: { projectId: string; name: EnvironmentName }) => environmentHostname(env.projectId, env.name);
export const DEFAULT_DRAIN_MS = 2_000;

export class DeploymentOperations {
  readonly runner: DeploymentRunner;
  private readonly leaseMs: number;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly store: ArtifactStore,
    private readonly logger: Logger,
    readonly options: DeploymentRuntimeOptions,
  ) {
    this.runner = options.runner;
    this.leaseMs = options.leaseMs ?? 120_000;
  }

  // ---- Environment lease (REQ-46) ----

  /** Takes the lease when free or expired; `takeover` when an expired lease of another holder was taken. */
  async tryLease(environmentId: string): Promise<{ token: string; takeover: boolean } | null> {
    const token = randomUUID();
    const rows = await this.prisma.$queryRaw<{ takeover: boolean }[]>`
      WITH old AS (SELECT id, "leaseToken" FROM "Environment" WHERE id = ${environmentId}::uuid FOR UPDATE)
      UPDATE "Environment" e
      SET "leaseToken" = ${token}::uuid, "leaseExpiresAt" = now() + ${this.leaseMs} * interval '1 millisecond'
      FROM old
      WHERE e.id = old.id AND (e."leaseToken" IS NULL OR e."leaseExpiresAt" < now())
      RETURNING (old."leaseToken" IS NOT NULL) AS takeover`;
    return rows[0] ? { token, takeover: rows[0].takeover } : null;
  }

  private holdLease(environmentId: string, token: string): () => void {
    const timer = setInterval(
      () => {
        void this.prisma.$executeRaw`
          UPDATE "Environment" SET "leaseExpiresAt" = now() + ${this.leaseMs} * interval '1 millisecond'
          WHERE id = ${environmentId}::uuid AND "leaseToken" = ${token}::uuid`.catch(() => undefined);
      },
      Math.max(1_000, Math.floor(this.leaseMs / 3)),
    );
    return () => clearInterval(timer);
  }

  async releaseLease(environmentId: string, token: string): Promise<void> {
    await this.prisma.$executeRaw`
      UPDATE "Environment" SET "leaseToken" = NULL, "leaseExpiresAt" = NULL
      WHERE id = ${environmentId}::uuid AND "leaseToken" = ${token}::uuid`.catch(() => undefined);
  }

  /**
   * Makes Podman match the database for one environment (REQ-46, REQ-81): deployments left running (other than
   * `exceptDeploymentId`) fail `interrupted`, pods that are neither current nor previous are removed, and the upstream
   * is rewritten to the current pod (started again when it is stopped and the environment should run).
   */
  async reconcileEnvironment(environmentId: string, exceptDeploymentId?: string): Promise<void> {
    const interrupted = await this.prisma.deployment.findMany({
      where: { environmentId, status: 'running', ...(exceptDeploymentId ? { id: { not: exceptDeploymentId } } : {}) },
      select: { id: true },
    });
    for (const row of interrupted) {
      await this.prisma.deployment.updateMany({
        where: { id: row.id, status: 'running' },
        data: { status: 'failed', failureDetail: 'interrupted', phase: null, finishedAt: new Date() },
      });
    }
    const env = await this.prisma.environment.findUniqueOrThrow({ where: { id: environmentId } });
    const keep = new Set([podOf(env.currentDeploymentId), podOf(env.previousDeploymentId)].filter((p): p is string => p !== null));
    const owned = await this.runner.listOwned().catch(() => ({ pods: [], edges: [], networks: [] }));
    for (const pod of owned.pods) {
      if (pod.environmentId === environmentId && !keep.has(pod.name) && pod.deploymentId !== exceptDeploymentId) await this.runner.removePod(pod.name);
    }
    for (const row of interrupted) {
      const pod = podOf(row.id) as string;
      if (!keep.has(pod)) await this.runner.removePod(pod);
    }
    const current = podOf(env.currentDeploymentId);
    let address: string | null = null;
    if (current && env.desiredState === 'running') {
      const state = await this.runner.podState(current);
      if (state === 'running') address = await this.runner.addressOf(current, environmentId);
      else if (state === 'stopped') address = (await this.runner.startExistingPod(current, environmentId).catch(() => null))?.address ?? null;
    }
    await this.runner.switchUpstream({ environmentId, address });
    if (env.status === 'deploying') {
      await this.prisma.environment.update({
        where: { id: environmentId },
        data: { status: env.currentReleaseId ? (address ? 'running' : env.desiredState === 'running' ? 'failed' : 'stopped') : 'empty' },
      });
    }
  }

  // ---- Ports (REQ-39, A-17, A-41) ----

  private async allocatePort(environmentId: string, previous: number | null): Promise<number> {
    const canBind = this.options.canBind ?? canBindLoopback;
    const reserved = new Set(this.options.reservedPorts ?? []);
    const env = await this.prisma.environment.findUniqueOrThrow({ where: { id: environmentId }, select: { projectId: true, organizationId: true } });
    // The bind test is fast; a held lock while probing a handful of ports is fine (one allocation at a time host-wide).
    return this.prisma.$transaction(async (tx) => {
      await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${env.projectId}::uuid FOR NO KEY UPDATE`;
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('aico_env_port'))`;
      const used = new Set((await tx.environment.findMany({ where: { port: { not: null } }, select: { port: true } })).map((e) => e.port as number));
      for (let port = this.options.portRange.from; port <= this.options.portRange.to; port++) {
        if (used.has(port) || reserved.has(port) || port === previous) continue;
        if (!(await canBind(port))) continue;
        await tx.environment.update({ where: { id: environmentId }, data: { port } });
        if (previous !== null) {
          await tx.auditLog.create({
            data: { organizationId: env.organizationId, actorUserId: null, action: AUDIT_ACTIONS.ENVIRONMENT_PORT_CHANGED, targetType: 'environment', targetId: environmentId, metadata: { from: previous, to: port } },
          });
        }
        return port;
      }
      throw new OperationFailure('ports_exhausted', 'No port of WORKER_ENV_PORT_RANGE is free.', true);
    }, TX_OPTIONS);
  }

  /** The environment's port (allocated at its first operation) and its edge, network and upstream (REQ-35, A-18). */
  private async ensureEnvironment(environmentId: string, log: CappedLog): Promise<number> {
    let env = await this.prisma.environment.findUniqueOrThrow({ where: { id: environmentId } });
    let port = env.port ?? (await this.allocatePort(environmentId, null));
    const upstream = await this.currentUpstream(env.id, env.currentDeploymentId, env.desiredState);
    for (let attempt = 0; attempt < 2; attempt++) {
      const ensured = await this.runner.ensureEnvironment({ environmentId, port, hostname: hostnameOf(env), upstream, environment: env.name });
      if (ensured.status === 'ok') {
        if (ensured.recreated.edge || ensured.recreated.network) log.write(`environment: ${ensured.recreated.network ? 'network created; ' : ''}${ensured.recreated.edge ? 'edge started' : ''} on 127.0.0.1:${port}\n`);
        return port;
      }
      if (ensured.status === 'error') throw new OperationFailure('deploy_infrastructure', `The environment could not be prepared: ${ensured.message}.`, true);
      // A-17: another process holds the port and no edge of ours does: move to a new port (audited, notified).
      log.write(`environment: port ${port} is in use by another process; allocating a new one\n`);
      port = await this.allocatePort(environmentId, port);
      env = await this.prisma.environment.findUniqueOrThrow({ where: { id: environmentId } });
    }
    throw new OperationFailure('ports_exhausted', 'The environment could not publish its port.', true);
  }

  private async currentUpstream(environmentId: string, currentDeploymentId: string | null, desiredState: string): Promise<string | null> {
    const pod = podOf(currentDeploymentId);
    if (!pod || desiredState !== 'running') return null;
    return this.runner.addressOf(pod, environmentId).catch(() => null);
  }

  // ---- Operations ----

  /**
   * Runs one deployment row (queued or already running for this caller) to a terminal status. `busy` when another
   * operation holds the environment; the row is then untouched.
   */
  async execute(deploymentId: string, ctx: OperationContext): Promise<OperationResult> {
    const deployment = await this.prisma.deployment.findUniqueOrThrow({ where: { id: deploymentId }, include: { release: true, environment: true } });
    const environmentId = deployment.environmentId;
    const lease = await this.tryLease(environmentId);
    if (!lease) return { status: 'busy' };
    const stopRenew = this.holdLease(environmentId, lease.token);
    const log = new CappedLog(DEPLOYMENT_LOG_MAX_BYTES);
    const started = Date.now();
    let crashed = false;
    try {
      if (lease.takeover) {
        log.write('lease: took over an expired lease; reconciling the environment first\n');
        await this.reconcileEnvironment(environmentId, deploymentId);
      }
      const start = { where: { id: deploymentId, status: { in: ['queued' as const, 'running' as const] } }, data: { status: 'running' as const, startedAt: new Date(), phase: 'starting' as const } };
      // S6-9: a stop is the environment's desired state before anything touches Podman, in the transaction that starts its
      // row: a crash from here on leaves it stopped (reconcile never starts it again), never half running.
      const marked =
        deployment.action === 'stop'
          ? await this.prisma.$transaction(async (tx) => {
              const updated = await tx.deployment.updateMany(start);
              if (updated.count > 0) await tx.environment.update({ where: { id: environmentId }, data: { desiredState: 'stopped' } });
              return updated;
            }, TX_OPTIONS)
          : await this.prisma.deployment.updateMany(start);
      if (marked.count === 0) return { status: 'cancelled' };
      ctx.emit?.('deployment.started', { deploymentId, environmentId, action: deployment.action, releaseId: deployment.releaseId });
      const before = deployment.environment;
      try {
        // A stop needs no edge: the edge is stopped with the environment (F6).
        if (deployment.action !== 'stop') {
          await this.prisma.environment.update({ where: { id: environmentId }, data: { status: 'deploying' } });
          await this.ensureEnvironment(environmentId, log);
        }
        const outcome = await this.run(deployment, ctx, log);
        await this.finish(deploymentId, outcome.status === 'rolled_back' ? 'rolled_back' : 'succeeded', null, log, started);
        if (outcome.status === 'succeeded') await this.retain(deployment.projectId).catch((error: unknown) => this.logger.warn({ error: describeError(error) }, 'Image retention failed'));
        ctx.emit?.('deployment.finished', { deploymentId, environmentId, status: outcome.status === 'rolled_back' ? 'rolled_back' : 'succeeded' });
        return outcome;
      } catch (error) {
        if (error instanceof SimulatedCrash) {
          crashed = true;
          throw error;
        }
        const aborted = ctx.signal.aborted && !(error instanceof OperationFailure);
        const failure =
          error instanceof OperationFailure
            ? error
            : error instanceof DeployError
              ? new OperationFailure(error.message === 'release_image_missing' ? 'release_image_missing' : 'deploy_infrastructure', error.message === 'release_image_missing' ? 'The release image is not in the image store.' : error.message, error.message !== 'release_image_missing')
              : new OperationFailure('deploy_infrastructure', 'The deployment could not run.', true);
        if (!(error instanceof OperationFailure) && !(error instanceof DeployError)) this.logger.error({ deploymentId, error: describeError(error) }, 'Deployment failed');
        log.write(`failed: ${failure.message}\n`);
        // The environment is unchanged: back to what it was, and a slot reserved for this operation is given back.
        await this.prisma.environment.update({ where: { id: environmentId }, data: { status: before.status } }).catch(() => undefined);
        if (before.desiredState !== 'running' && deployment.action !== 'stop') await this.prisma.$transaction((tx) => releaseEnvironmentSlot(tx, environmentId), TX_OPTIONS).catch(() => undefined);
        if (failure.detail === 'release_image_missing' && deployment.releaseId) {
          await this.prisma.release.updateMany({ where: { id: deployment.releaseId, imageRemovedAt: null }, data: { imageRemovedAt: new Date() } });
        }
        await this.finish(deploymentId, aborted ? 'cancelled' : 'failed', aborted ? null : failure.detail, log, started);
        ctx.emit?.('deployment.finished', { deploymentId, environmentId, status: aborted ? 'cancelled' : 'failed', failureDetail: failure.detail });
        if (aborted) return { status: 'cancelled' };
        return { status: 'failed', detail: failure.detail, failures: failure.failures, smoke: (error as { smoke?: SmokeOutcome }).smoke ?? null, infrastructure: failure.infrastructure, message: failure.message };
      }
    } finally {
      stopRenew();
      // A crash leaves its lease to expire, as a dead worker would.
      if (!crashed) await this.releaseLease(environmentId, lease.token);
    }
  }

  private async setPhase(deploymentId: string, phase: DeploymentPhase, log: CappedLog): Promise<void> {
    log.write(`phase: ${phase}\n`);
    await this.prisma.deployment.updateMany({ where: { id: deploymentId, status: 'running' }, data: { phase } });
  }

  private async finish(deploymentId: string, status: 'succeeded' | 'failed' | 'rolled_back' | 'cancelled', detail: DeploymentFailureDetail | null, log: CappedLog, started: number): Promise<void> {
    const row = await this.prisma.deployment.findUniqueOrThrow({ where: { id: deploymentId }, select: { organizationId: true, projectId: true } });
    let stored: { key: string; sha256: string; size: number } | null = null;
    try {
      const key = phase6StorageKey('deployment-log', { organizationId: row.organizationId, projectId: row.projectId, id: deploymentId });
      const put = await this.store.put(key, log.toBuffer());
      stored = { key, sha256: put.sha256, size: put.size };
    } catch {
      stored = null;
    }
    await this.prisma.deployment.updateMany({
      where: { id: deploymentId, status: 'running' },
      data: {
        status,
        failureDetail: detail,
        phase: null,
        finishedAt: new Date(),
        durationMs: Math.max(0, Date.now() - started),
        ...(stored ? { logKey: stored.key, logSha256: stored.sha256, logSizeBytes: stored.size } : {}),
      },
    });
  }

  private async probeAll(environmentId: string, deploymentId: string, address: string, ctx: OperationContext, log: CappedLog): Promise<void> {
    await this.setPhase(deploymentId, 'health', log);
    const health = await this.runner.probe({ environmentId, address, mode: 'health', timeoutMs: this.options.healthTimeoutMs ?? 60_000, signal: ctx.signal, deploymentId, runId: ctx.runId ?? null });
    log.write(health.log.endsWith('\n') ? health.log : `${health.log}\n`);
    if (ctx.signal.aborted) throw new Error('aborted');
    if (!health.ok) throw new OperationFailure(health.infrastructure ? 'deploy_infrastructure' : 'health_failed', 'The new deployment did not become healthy.', health.infrastructure, health.failures);
    await this.setPhase(deploymentId, 'probes', log);
    const platform = await this.runner.probe({ environmentId, address, mode: 'platform', timeoutMs: this.options.probeTimeoutMs ?? 15_000, signal: ctx.signal, deploymentId, runId: ctx.runId ?? null });
    log.write(platform.log.endsWith('\n') ? platform.log : `${platform.log}\n`);
    if (ctx.signal.aborted) throw new Error('aborted');
    if (!platform.ok) throw new OperationFailure(platform.infrastructure ? 'deploy_infrastructure' : 'probes_failed', 'The platform probes failed.', platform.infrastructure, platform.failures);
  }

  private async runSmoke(environmentId: string, deploymentId: string, address: string, ctx: OperationContext, log: CappedLog): Promise<SmokeOutcome> {
    const smoke = ctx.smoke as NonNullable<OperationContext['smoke']>;
    await this.setPhase(deploymentId, 'smoke', log);
    // The results directory is the orchestrator's: emptied before the step, read back only as a small regular file.
    await rm(smoke.resultsDir, { recursive: true, force: true });
    await mkdir(smoke.resultsDir, { recursive: true, mode: 0o700 });
    await mkdir(path.join(smoke.workspaceDir, '.aico'), { recursive: true }).catch(() => undefined);
    const result = await this.runner.runSmoke({ environmentId, deploymentId, address, workspaceDir: smoke.workspaceDir, resultsDir: smoke.resultsDir, runId: ctx.runId ?? deploymentId, timeoutMs: smoke.timeoutMs, signal: ctx.signal });
    log.write(`smoke: ${result.summary}\n`);
    // S6-5: read only after the runner removed the container; never through a link, a FIFO or past the cap (fstat).
    const resultsBytes = await readSmokeResults(smoke.resultsDir, SMOKE_RESULTS_MAX_BYTES);
    return { result, resultsBytes };
  }

  private async run(
    deployment: { id: string; action: string; releaseId: string | null; release: { id: string; imageId: string | null; imageRemovedAt: Date | null; tag: string } | null; environment: { id: string; name: string; currentReleaseId: string | null; currentDeploymentId: string | null; previousReleaseId: string | null; previousDeploymentId: string | null } },
    ctx: OperationContext,
    log: CappedLog,
  ): Promise<{ status: 'succeeded'; smoke: SmokeOutcome | null } | { status: 'rolled_back' }> {
    const env = await this.prisma.environment.findUniqueOrThrow({ where: { id: deployment.environment.id } });
    const environmentId = env.id;
    const kind = env.name;
    const imageOf = async (releaseId: string) => {
      const release = await this.prisma.release.findUniqueOrThrow({ where: { id: releaseId }, select: { id: true, imageId: true, imageRemovedAt: true, tag: true } });
      if (!release.imageId || release.imageRemovedAt || !(await this.runner.imageExists(release.imageId))) {
        if (release.imageId && !release.imageRemovedAt) await this.prisma.release.update({ where: { id: release.id }, data: { imageRemovedAt: new Date() } });
        throw new OperationFailure('release_image_missing', 'The release image is not in the image store.', false);
      }
      return release as { id: string; imageId: string; tag: string };
    };

    if (deployment.action === 'stop') {
      await this.options.hooks?.beforeStopPod?.(deployment.id);
      await this.runner.switchUpstream({ environmentId, address: null });
      const current = podOf(env.currentDeploymentId);
      if (current) await this.runner.stopPod(current);
      // F6: a stopped environment publishes nothing; its port stays its own and the next start runs the edge again.
      await this.runner.stopEdge(environmentId);
      await this.prisma.environment.update({ where: { id: environmentId }, data: { desiredState: 'stopped', status: 'stopped', health: 'unknown', consecutiveHealthFailures: 0 } });
      log.write('stopped: the deployment and the edge are stopped\n');
      return { status: 'succeeded', smoke: null };
    }

    // The pod that will serve: a new one (deploy), or the current (start) or previous (rollback) one, started again or
    // recreated from its retained image.
    let servingDeploymentId: string;
    let address: string;
    let servingReleaseId: string;
    if (deployment.action === 'deploy') {
      const release = await imageOf(deployment.releaseId as string);
      await this.setPhase(deployment.id, 'starting', log);
      const pod = await this.runner.startPod({ deploymentId: deployment.id, environmentId, environment: kind, imageId: release.imageId, releaseId: release.id, releaseTag: release.tag });
      await this.prisma.deployment.updateMany({ where: { id: deployment.id, status: 'running' }, data: { podName: pod.podName } });
      servingDeploymentId = deployment.id;
      address = pod.address;
      servingReleaseId = release.id;
    } else {
      const targetReleaseId = deployment.action === 'rollback' ? env.previousReleaseId : env.currentReleaseId;
      const targetDeploymentId = deployment.action === 'rollback' ? env.previousDeploymentId : env.currentDeploymentId;
      if (!targetReleaseId || !targetDeploymentId) throw new OperationFailure(null, deployment.action === 'rollback' ? 'There is no previous release to roll back to.' : 'There is no release to start.', false);
      const release = await imageOf(targetReleaseId);
      await this.setPhase(deployment.id, 'starting', log);
      const existing = podOf(targetDeploymentId) as string;
      const state = await this.runner.podState(existing);
      if (state === 'running') {
        address = (await this.runner.addressOf(existing, environmentId)) ?? (await this.runner.startExistingPod(existing, environmentId)).address;
        servingDeploymentId = targetDeploymentId;
      } else if (state === 'stopped') {
        address = (await this.runner.startExistingPod(existing, environmentId)).address;
        servingDeploymentId = targetDeploymentId;
      } else {
        const pod = await this.runner.startPod({ deploymentId: deployment.id, environmentId, environment: kind, imageId: release.imageId, releaseId: release.id, releaseTag: release.tag });
        address = pod.address;
        servingDeploymentId = deployment.id;
      }
      await this.prisma.deployment.updateMany({ where: { id: deployment.id, status: 'running' }, data: { podName: podOf(servingDeploymentId) } });
      servingReleaseId = release.id;
    }

    let smoke: SmokeOutcome | null = null;
    try {
      await this.probeAll(environmentId, deployment.id, address, ctx, log);
      if (deployment.action === 'deploy' && ctx.smoke) {
        smoke = await this.runSmoke(environmentId, deployment.id, address, ctx, log);
        if (ctx.signal.aborted) throw new Error('aborted');
        if (smoke.result.status !== 'passed') {
          const failure = new OperationFailure(smoke.result.status === 'error' ? 'deploy_infrastructure' : 'smoke_failed', smoke.result.summary, smoke.result.status === 'error');
          Object.assign(failure, { smoke });
          throw failure;
        }
      }
      await this.options.hooks?.beforeSwitch?.(deployment.id);
    } catch (error) {
      // Nothing switched: a pod created for this operation goes; a previous or current pod started again stops again.
      if (servingDeploymentId === deployment.id) await this.runner.removePod(podOf(deployment.id) as string);
      else if (servingDeploymentId !== env.currentDeploymentId || env.desiredState !== 'running') await this.runner.stopPod(podOf(servingDeploymentId) as string);
      throw error;
    }

    // ---- Switch: the database first (REQ-42.6), then the upstream file. ----
    await this.setPhase(deployment.id, 'switching', log);
    const oldCurrent = { releaseId: env.currentReleaseId, deploymentId: env.currentDeploymentId };
    const oldPrevious = { releaseId: env.previousReleaseId, deploymentId: env.previousDeploymentId };
    const sameRelease = oldCurrent.releaseId === servingReleaseId;
    const next =
      deployment.action === 'start' || sameRelease
        ? { currentReleaseId: servingReleaseId, currentDeploymentId: servingDeploymentId, previousReleaseId: oldPrevious.releaseId, previousDeploymentId: oldPrevious.deploymentId }
        : { currentReleaseId: servingReleaseId, currentDeploymentId: servingDeploymentId, previousReleaseId: oldCurrent.releaseId, previousDeploymentId: oldCurrent.deploymentId };
    if (next.previousReleaseId === next.currentReleaseId) {
      next.previousReleaseId = null;
      next.previousDeploymentId = null;
    }
    await this.prisma.environment.update({ where: { id: environmentId }, data: { ...next, desiredState: 'running' } });
    await this.options.hooks?.afterSwitchCommit?.(deployment.id);
    await this.runner.switchUpstream({ environmentId, address });
    log.write(`switched: the edge serves ${address}\n`);
    ctx.emit?.('deployment.switched', { deploymentId: deployment.id, environmentId, releaseId: servingReleaseId });
    await this.options.hooks?.afterUpstreamWrite?.(deployment.id);

    // ---- Production post-switch check (REQ-43): through the edge; switch back on failure. ----
    if (ctx.postSwitchCheck && deployment.action === 'deploy') {
      const port = (await this.prisma.environment.findUniqueOrThrow({ where: { id: environmentId }, select: { port: true } })).port as number;
      const hostname = hostnameOf(env);
      const health = await this.runner.probeEdge({ port, hostname, mode: 'health', timeoutMs: this.options.probeTimeoutMs ?? 15_000 });
      const platform = health.ok ? await this.runner.probeEdge({ port, hostname, mode: 'platform', timeoutMs: this.options.probeTimeoutMs ?? 15_000 }) : health;
      if (!platform.ok) {
        log.write(`post-switch check failed: ${platform.failures.map((f) => f.detail).join('; ')}\n`);
        const previousPod = podOf(oldCurrent.deploymentId);
        let previousAddress: string | null = null;
        if (previousPod) {
          const state = await this.runner.podState(previousPod);
          previousAddress = state === 'running' ? await this.runner.addressOf(previousPod, environmentId) : state === 'stopped' ? (await this.runner.startExistingPod(previousPod, environmentId).catch(() => null))?.address ?? null : null;
        }
        await this.prisma.environment.update({
          where: { id: environmentId },
          data: {
            currentReleaseId: previousAddress ? oldCurrent.releaseId : null,
            currentDeploymentId: previousAddress ? oldCurrent.deploymentId : null,
            previousReleaseId: previousAddress ? oldPrevious.releaseId : null,
            previousDeploymentId: previousAddress ? oldPrevious.deploymentId : null,
            status: previousAddress ? 'running' : 'failed',
            health: 'unknown',
          },
        });
        await this.runner.switchUpstream({ environmentId, address: previousAddress });
        await this.runner.removePod(podOf(deployment.id) as string);
        log.write(previousAddress ? 'rolled back to the previous release\n' : 'no previous release: the environment is failed and its edge answers 503\n');
        return { status: 'rolled_back' };
      }
    }

    // ---- Drain, then stop the old pod (kept as previous) and remove the one before it. ----
    await this.setPhase(deployment.id, 'draining', log);
    const oldPod = podOf(oldCurrent.deploymentId);
    if (oldPod && oldCurrent.deploymentId !== servingDeploymentId) {
      await new Promise((resolve) => setTimeout(resolve, this.options.drainMs ?? DEFAULT_DRAIN_MS));
      await this.runner.stopPod(oldPod);
    }
    const olderPod = podOf(oldPrevious.deploymentId);
    if (olderPod && oldPrevious.deploymentId !== next.previousDeploymentId && oldPrevious.deploymentId !== servingDeploymentId) await this.runner.removePod(olderPod);
    // F11: the serving pod just passed the health probe and the platform probes.
    await this.prisma.environment.update({ where: { id: environmentId }, data: { status: 'running', health: 'healthy', healthCheckedAt: new Date(), consecutiveHealthFailures: 0 } });
    return { status: 'succeeded', smoke };
  }

  // ---- Retention (REQ-83) ----

  /**
   * Keeps the images of every environment's current and previous release and of the newest `imageRetention` releases
   * of the project; removes the others (`imageRemovedAt`). Images of building releases are never removed.
   */
  async retain(projectId: string): Promise<string[]> {
    const envs = await this.prisma.environment.findMany({ where: { projectId }, select: { currentReleaseId: true, previousReleaseId: true } });
    const keep = new Set(envs.flatMap((e) => [e.currentReleaseId, e.previousReleaseId]).filter((id): id is string => id !== null));
    const newest = await this.prisma.release.findMany({ where: { projectId }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }], take: this.options.imageRetention, select: { id: true } });
    for (const release of newest) keep.add(release.id);
    const releases = await this.prisma.release.findMany({ where: { projectId, imageId: { not: null }, imageRemovedAt: null }, select: { id: true, imageId: true, status: true } });
    const removed: string[] = [];
    for (const release of releases) {
      if (keep.has(release.id) || release.status === 'building' || !release.imageId) continue;
      await this.runner.removeImage(release.imageId);
      await this.prisma.release.update({ where: { id: release.id }, data: { imageRemovedAt: new Date() } });
      removed.push(release.id);
    }
    return removed;
  }

  /**
   * Retention for every project with a removable image (F5): run at worker start, so images of releases that ended
   * without a successful deploy (rejected or cancelled in the API, a failure before this worker's restart) do not stay.
   */
  async retainAll(): Promise<number> {
    const projects = await this.prisma.release.groupBy({ by: ['projectId'], where: { imageId: { not: null }, imageRemovedAt: null, status: { not: 'building' } } });
    let removed = 0;
    for (const { projectId } of projects) removed += (await this.retain(projectId).catch((error: unknown) => (this.logger.warn({ projectId, error: describeError(error) }, 'Image retention failed'), []))).length;
    return removed;
  }
}
