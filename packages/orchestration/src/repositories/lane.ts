import { randomUUID } from 'node:crypto';
import { type Prisma, type PrismaClient, type Repository } from '@aico/database';
import { type GitProvider, GitProviderError, type IncompatibleReason, redactSecrets } from '@aico/git-provider';
import type { Logger } from '@aico/observability';
import { CODING_ROLES, REPOSITORY_JOB_MAX_ATTEMPTS, RETARGET_FAILURE_DETAILS, type RetargetFailureDetail, RUN_FAILURE_DETAILS, type RunFailureDetail } from '@aico/shared';
import { backoffMs } from '../backoff.ts';
import { scriptsOf } from '../check-support.ts';
import { describeError } from '../describe-error.ts';
import { type GitProviderResolver, GitProviderResolutionError } from '../git-providers.ts';
import { applyRepositoryJobFailure, type ClaimedRepositoryJob, claimRepositoryJobs, expiredLeaseJobIds, finishJob, lockJob, renewJobLease, requeueJob } from '../queue.ts';

/**
 * ADR 0019 repository lane (C-3, REQ-18, REQ-24, REQ-36): `repository` jobs (`link`, `retarget`) on their own queue,
 * claimed by their own poll loop with their own claim, lease renewal and reaper (modelled on the deployments lane), so
 * the orchestrator's reaper never sees them. At most REPOSITORY_JOB_MAX_ATTEMPTS attempts; the last failed or reaped
 * attempt applies the failure to the repository. Status changes fire the existing `repository.status` NOTIFY.
 */

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;
/** Repository operations at once (each is a handful of GitHub calls). */
export const DEFAULT_REPOSITORY_CONCURRENCY = 1;
/** A retarget waiting for the repository's merge lease (a merge in progress) comes back this soon, attempt refunded. */
export const MERGE_LEASE_BUSY_RETRY_MS = 5_000;

export interface RepositoryLaneOptions {
  prisma: PrismaClient;
  gitProviders: GitProviderResolver;
  logger: Logger;
  queue: string;
  workerId: string;
  concurrency?: number;
  pollIntervalMs: number;
  leaseMs?: number;
  heartbeatMs?: number;
  /** The repository merge lease taken by a retarget (the same lease merges take, A-10). Default 120 s. */
  mergeLeaseMs?: number;
}

/** Why a link failed, as the repository's `failureDetail` (and `incompatibleReason` for link_incompatible). */
interface LinkFailure {
  detail: RunFailureDetail;
  incompatibleReason: IncompatibleReason | null;
  retryable: boolean;
  message: string;
}

const REPOSITORY_FAILURE_DETAILS = new Set<string>([
  'provider_unavailable',
  'provider_refused',
  'provider_not_found',
  'branch_protection_unavailable',
  'sandbox_unavailable',
  'repository_not_adopted',
  'provider_mismatch',
  'github_not_connected',
  'github_connection_invalid',
  'github_permission_missing',
  'target_branch_missing',
  'link_incompatible',
]);

/** A provider or resolution failure as a repository failure (ADR 0019, C-16). */
export function repositoryFailureOf(error: unknown): LinkFailure {
  if (error instanceof GitProviderResolutionError) return { detail: error.detail, incompatibleReason: null, retryable: false, message: error.message };
  if (error instanceof GitProviderError) {
    const base = { incompatibleReason: null, retryable: error.retryable, message: error.message };
    switch (error.reason) {
      case 'token_rejected':
        return { ...base, detail: 'github_connection_invalid', retryable: false };
      case 'permission_missing':
        return { ...base, detail: 'github_permission_missing', retryable: false };
      case 'link_incompatible':
        return { ...base, detail: 'link_incompatible', incompatibleReason: error.incompatibleReason ?? 'no_package_json', retryable: false };
      case 'target_branch_protected':
        // The link refuses a branch protected by other rules up front (C-23); one protected meanwhile can't be used.
        return { ...base, detail: 'branch_protection_unavailable', retryable: false };
      default: {
        const detail = RUN_FAILURE_DETAILS.find((d) => d === error.failure && REPOSITORY_FAILURE_DETAILS.has(d)) ?? 'provider_unavailable';
        return { ...base, detail };
      }
    }
  }
  return { detail: 'provider_unavailable', incompatibleReason: null, retryable: true, message: 'The repository operation failed.' };
}

/** A failure as a retarget's `retargetFailureDetail` (the repository stays ready on its previous target, A-2). */
export function retargetFailureOf(error: unknown): RetargetFailureDetail {
  if (error instanceof GitProviderError && error.reason === 'target_branch_protected') return 'target_branch_protected';
  const { detail } = repositoryFailureOf(error);
  return RETARGET_FAILURE_DETAILS.find((d) => d === detail) ?? (detail === 'provider_mismatch' ? 'provider_refused' : 'provider_unavailable');
}

class RetargetBusy extends Error {}

/** S5: root scripts with secret-looking values (and names) redacted by the in-house scanner. */
export function redactedScripts(scripts: Record<string, string>): { value: Record<string, string>; redactions: number } {
  let redactions = 0;
  const value = Object.fromEntries(
    Object.entries(scripts).map(([name, command]) => {
      const safeName = redactSecrets(name, 'linked:scripts');
      const safeCommand = redactSecrets(command, `linked:scripts.${name}`);
      redactions += safeName.count + safeCommand.count;
      return [safeName.text, safeCommand.text];
    }),
  );
  return { value, redactions };
}

export class RepositoryLane {
  private readonly shutdown = new AbortController();
  private readonly running = new Set<Promise<unknown>>();
  private loop: Promise<void> | null = null;
  private wake: (() => void) | null = null;
  private readonly leaseMs: number;
  private readonly concurrency: number;
  private readonly mergeLeaseMs: number;

  constructor(private readonly options: RepositoryLaneOptions) {
    this.leaseMs = options.leaseMs ?? 120_000;
    this.concurrency = options.concurrency ?? DEFAULT_REPOSITORY_CONCURRENCY;
    this.mergeLeaseMs = options.mergeLeaseMs ?? 120_000;
  }

  get inFlight(): number {
    return this.running.size;
  }

  start(): void {
    if (!this.loop) this.loop = this.run();
  }

  /** Stops claiming; an operation in flight finishes (bounded by the worker's exit cap). */
  async stop(timeoutMs = 15_000): Promise<void> {
    this.shutdown.abort();
    this.wake?.();
    await this.loop;
    await Promise.race([Promise.allSettled([...this.running]), new Promise((resolve) => setTimeout(resolve, timeoutMs).unref())]);
  }

  claim(limit: number): Promise<ClaimedRepositoryJob[]> {
    return claimRepositoryJobs(this.options.prisma, { queue: this.options.queue, workerId: this.options.workerId, limit, leaseMs: this.leaseMs });
  }

  /** Claims and processes due repository jobs one at a time until none is due (tests and tooling). */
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
      let claimed: ClaimedRepositoryJob[] = [];
      try {
        await this.reapExpiredLeases();
        const free = this.concurrency - this.running.size;
        claimed = free > 0 ? await this.claim(free) : [];
      } catch (error) {
        this.options.logger.error({ err: describeError(error) }, 'Repository poll failed');
      }
      for (const job of claimed) {
        const task = this.process(job)
          .catch((error: unknown) => this.options.logger.error({ err: describeError(error), jobId: job.id }, 'Repository job failed'))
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

  private finish(job: ClaimedRepositoryJob, status: 'done' | 'dead', error?: string): Promise<void> {
    return this.options.prisma.$transaction(async (tx) => {
      const locked = await lockJob(tx, job.id);
      if (locked?.status === 'leased' && locked.leaseToken === job.leaseToken) await finishJob(tx, job.id, status, error);
    }, TX_OPTIONS);
  }

  /** One repository job: `link` checks and protects a linked repository; `retarget` switches its target branch. */
  async process(job: ClaimedRepositoryJob): Promise<string> {
    const { prisma } = this.options;
    const repository = await prisma.repository.findFirst({ where: { id: job.payload.repositoryId, organizationId: job.organizationId } });
    if (!repository) {
      await this.finish(job, 'dead', 'Repository not found');
      return 'missing';
    }
    const heartbeat = setInterval(
      () =>
        void renewJobLease(prisma, job, this.leaseMs).catch((error: unknown) =>
          this.options.logger.warn({ jobId: job.id, repositoryId: repository.id, err: describeError(error) }, 'Could not renew the repository job lease'),
        ),
      Math.max(1_000, Math.floor(this.options.heartbeatMs ?? this.leaseMs / 4)),
    );
    try {
      return job.payload.operation === 'link' ? await this.link(job, repository) : await this.retarget(job, repository, job.payload.branch);
    } finally {
      clearInterval(heartbeat);
    }
  }

  private log(job: ClaimedRepositoryJob, repository: Repository) {
    return { jobId: job.id, organizationId: repository.organizationId, repositoryId: repository.id, operation: job.payload.operation };
  }

  /** A retryable failure with attempts left goes back in line (the repository stays `provisioning`). */
  private async retryLater(job: ClaimedRepositoryJob, message: string): Promise<boolean> {
    if (job.attempts >= Math.min(job.maxAttempts, REPOSITORY_JOB_MAX_ATTEMPTS)) return false;
    await this.options.prisma.$transaction(async (tx) => {
      const locked = await lockJob(tx, job.id);
      if (locked?.status === 'leased' && locked.leaseToken === job.leaseToken) await requeueJob(tx, job.id, { delayMs: backoffMs(job.attempts), lastError: message.slice(0, 500) });
    }, TX_OPTIONS);
    return true;
  }

  // ---- link (REQ-18) ----

  private async link(job: ClaimedRepositoryJob, repository: Repository): Promise<string> {
    const { prisma } = this.options;
    if (repository.origin !== 'linked' || repository.status !== 'provisioning' || repository.githubRepositoryId === null) {
      await this.finish(job, 'done');
      return 'skipped';
    }
    try {
      const provider = await this.options.gitProviders.forRepository(repository);
      const info = await provider.linkRepository({ githubRepositoryId: repository.githubRepositoryId.toString(), targetBranch: repository.targetBranch, signal: this.shutdown.signal });
      // S5: the scripts reach agent prompts; a token-like value in one is redacted before it is stored.
      const scripts = redactedScripts(scriptsOf(info.scripts));
      const { count } = await prisma.repository.updateMany({
        where: { id: repository.id, status: 'provisioning', origin: 'linked' },
        data: {
          status: 'ready',
          mainSha: info.mainSha,
          name: info.name,
          externalUrl: info.externalUrl,
          defaultBranch: info.defaultBranch,
          ...(info.githubOwner ? { githubOwner: info.githubOwner } : {}),
          checkCapabilities: { lint: info.capabilities.lint, smoke: info.capabilities.smoke },
          linkedScripts: scripts.value as Prisma.InputJsonValue,
          failureDetail: null,
          incompatibleReason: null,
        },
      });
      await this.finish(job, 'done');
      this.options.logger.info({ ...this.log(job, repository), applied: count === 1, redactedScriptSecrets: scripts.redactions }, 'Linked repository checked');
      return 'ready';
    } catch (error) {
      const failure = repositoryFailureOf(error);
      this.options.logger.warn({ ...this.log(job, repository), failureDetail: failure.detail, incompatibleReason: failure.incompatibleReason }, 'Linking the repository failed');
      if (failure.retryable && (await this.retryLater(job, failure.message))) return 'retry';
      await this.applyLinkFailure(repository.id, failure);
      await this.finish(job, failure.retryable ? 'dead' : 'done', failure.message.slice(0, 500));
      return 'failed';
    }
  }

  private async applyLinkFailure(repositoryId: string, failure: Pick<LinkFailure, 'detail' | 'incompatibleReason'>): Promise<void> {
    await this.options.prisma.repository.updateMany({
      where: { id: repositoryId, status: 'provisioning', origin: 'linked' },
      data: { status: 'failed', failureDetail: failure.detail, incompatibleReason: failure.detail === 'link_incompatible' ? failure.incompatibleReason : null },
    });
  }

  // ---- retarget (REQ-24) ----

  private async retarget(job: ClaimedRepositoryJob, repository: Repository, branch: string): Promise<string> {
    const { prisma } = this.options;
    if (repository.status !== 'provisioning' || repository.pendingTargetBranch !== branch) {
      await this.finish(job, 'done');
      return 'skipped';
    }
    // The repository's merge lease: no merge moves the target while it changes (A-10).
    const token = randomUUID();
    if (!(await this.tryMergeLease(repository.id, token))) {
      await prisma.$transaction((tx) => requeueJob(tx, job.id, { delayMs: MERGE_LEASE_BUSY_RETRY_MS, refundAttempt: true, lastError: 'A merge holds the repository' }), TX_OPTIONS);
      return 'busy';
    }
    const renew = setInterval(
      () =>
        void this.renewMergeLease(repository.id, token).catch((error: unknown) =>
          this.options.logger.warn({ jobId: job.id, repositoryId: repository.id, err: describeError(error) }, 'Could not renew the repository merge lease'),
        ),
      Math.max(1_000, Math.floor(this.mergeLeaseMs / 3)),
    );
    try {
      // Re-checked under the lease (REQ-24): an agent pull request opened, or a coding or release run started, meanwhile.
      if (await this.busy(repository)) throw new RetargetBusy();
      const provider: GitProvider = await this.options.gitProviders.forRepository(repository);
      let name = repository.name;
      let externalUrl = repository.externalUrl;
      let defaultBranch = repository.defaultBranch;
      if (repository.githubRepositoryId !== null) {
        // REQ-35: renames are followed; a repository gone or moved to another owner is not used.
        const resolved = await provider.resolveRepository({ githubRepositoryId: repository.githubRepositoryId.toString(), signal: this.shutdown.signal });
        if (!resolved || (repository.githubOwner !== null && resolved.owner.toLowerCase() !== repository.githubOwner.toLowerCase())) {
          throw new GitProviderError('provider_not_found', 'GitHub no longer finds this repository under its owner.', false);
        }
        ({ name, externalUrl, defaultBranch } = resolved);
      }
      const head = await provider.branchHead({ name, branch, signal: this.shutdown.signal });
      if (!head) throw new GitProviderError('target_branch_missing', `The branch ${branch} does not exist on GitHub.`, false);
      // Protection is applied before the change takes effect; the old target's protection is left as it is (S Key decisions).
      await provider.protectBranch({ name, branch, signal: this.shutdown.signal });
      await prisma.repository.updateMany({
        where: { id: repository.id, status: 'provisioning', pendingTargetBranch: branch },
        data: {
          status: 'ready',
          targetBranch: branch,
          pendingTargetBranch: null,
          mainSha: head,
          name,
          externalUrl,
          defaultBranch,
          retargetFailureDetail: null,
          retargetFailedBranch: null,
          retargetFailedAt: null,
        },
      });
      await this.finish(job, 'done');
      this.options.logger.info(this.log(job, repository), 'Target branch changed');
      return 'ready';
    } catch (error) {
      const busy = error instanceof RetargetBusy;
      const detail: RetargetFailureDetail = busy ? 'target_branch_busy' : retargetFailureOf(error);
      const retryable = !busy && repositoryFailureOf(error).retryable;
      this.options.logger.warn({ ...this.log(job, repository), retargetFailureDetail: detail }, 'Changing the target branch failed');
      if (retryable && (await this.retryLater(job, error instanceof Error ? error.message.slice(0, 500) : 'The repository operation failed.'))) return 'retry';
      await this.applyRetargetFailure(repository.id, branch, detail);
      await this.finish(job, retryable ? 'dead' : 'done', `Retarget failed: ${detail}`);
      return 'failed';
    } finally {
      clearInterval(renew);
      await this.releaseMergeLease(repository.id, token);
    }
  }

  /** C-29, A-2: the repository stays ready on its previous target; the failure and the branch asked for are recorded. */
  private async applyRetargetFailure(repositoryId: string, branch: string, detail: RetargetFailureDetail): Promise<void> {
    await this.options.prisma.repository.updateMany({
      where: { id: repositoryId, status: 'provisioning', pendingTargetBranch: branch },
      data: { status: 'ready', pendingTargetBranch: null, retargetFailureDetail: detail, retargetFailedBranch: branch, retargetFailedAt: new Date() },
    });
  }

  /** An open agent pull request, or a coding or release run in progress (or its job queued or leased), in the project. */
  private async busy(repository: Repository): Promise<boolean> {
    const { prisma } = this.options;
    const open = await prisma.pullRequest.count({ where: { organizationId: repository.organizationId, repositoryId: repository.id, status: 'open' } });
    if (open > 0) return true;
    const running = await prisma.agentRun.count({
      where: {
        organizationId: repository.organizationId,
        projectId: repository.projectId,
        status: { in: ['queued', 'running'] },
        task: { OR: [{ assigneeRole: { in: [...CODING_ROLES] } }, { kind: 'release' }] },
      },
    });
    return running > 0;
  }

  private async tryMergeLease(repositoryId: string, token: string): Promise<boolean> {
    const rows = await this.options.prisma.$queryRaw<{ id: string }[]>`
      UPDATE "Repository" SET "mergeLeaseToken" = ${token}::uuid,
        "mergeLeaseExpiresAt" = now() + ${this.mergeLeaseMs} * interval '1 millisecond', "updatedAt" = now()
      WHERE id = ${repositoryId}::uuid AND ("mergeLeaseToken" IS NULL OR "mergeLeaseExpiresAt" < now())
      RETURNING id`;
    return rows.length === 1;
  }

  private async renewMergeLease(repositoryId: string, token: string): Promise<void> {
    await this.options.prisma.$executeRaw`
      UPDATE "Repository" SET "mergeLeaseExpiresAt" = now() + ${this.mergeLeaseMs} * interval '1 millisecond'
      WHERE id = ${repositoryId}::uuid AND "mergeLeaseToken" = ${token}::uuid`;
  }

  private async releaseMergeLease(repositoryId: string, token: string): Promise<void> {
    await this.options.prisma.$executeRaw`
      UPDATE "Repository" SET "mergeLeaseToken" = NULL, "mergeLeaseExpiresAt" = NULL
      WHERE id = ${repositoryId}::uuid AND "mergeLeaseToken" = ${token}::uuid`.catch((error: unknown) =>
      this.options.logger.warn({ repositoryId, error: describeError(error) }, 'Could not release the merge lease; it expires on its own'),
    );
  }

  /**
   * Repository jobs whose worker died (REQ-36, AC-42): back in line while attempts remain; the last one is dead-lettered
   * and its failure applied (a link fails `provider_unavailable`; a retarget keeps the previous target).
   */
  async reapExpiredLeases(limit = 20): Promise<number> {
    const { prisma } = this.options;
    let reaped = 0;
    for (const jobId of await expiredLeaseJobIds(prisma, this.options.queue, limit, 'repository')) {
      const done = await prisma.$transaction(async (tx) => {
        const locked = await lockJob(tx, jobId);
        if (!locked || locked.status !== 'leased' || !locked.expired) return false;
        if (locked.attempts < Math.min(locked.maxAttempts, REPOSITORY_JOB_MAX_ATTEMPTS)) {
          await requeueJob(tx, jobId, { delayMs: backoffMs(locked.attempts), lastError: 'Lease expired' });
          return true;
        }
        const job = await tx.job.findUniqueOrThrow({ where: { id: jobId }, select: { payload: true, organizationId: true } });
        const payload = job.payload as { repositoryId?: unknown; operation?: unknown; branch?: unknown };
        const repositoryId = typeof payload.repositoryId === 'string' && /^[0-9a-f-]{36}$/.test(payload.repositoryId) ? payload.repositoryId : null;
        if (repositoryId && (payload.operation === 'link' || payload.operation === 'retarget')) {
          await applyRepositoryJobFailure(tx, {
            organizationId: job.organizationId,
            repositoryId,
            operation: payload.operation,
            branch: typeof payload.branch === 'string' ? payload.branch : null,
          });
        }
        await finishJob(tx, jobId, 'dead', 'Lease expired on the last attempt');
        return true;
      }, TX_OPTIONS);
      if (done) reaped++;
    }
    return reaped;
  }
}
