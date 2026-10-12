import { createHash } from 'node:crypto';
import { mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { type RateLimitInfo, type RunFailure, type RuntimeEvent, type TransportSet } from '@aico/agent-runtime';
import { type ArtifactStore, checkLogStorageKey, phase6StorageKey, uuidv7 } from '@aico/artifact-store';
import { ensureEnvironmentRow, type Prisma, type PrismaClient } from '@aico/database';
import { assembleImageContext, buildManifest, CappedLog, logTail } from '@aico/execution-sandbox';
import { branchNameFor, type GitProvider, GitProviderError, GitWorkspace, removeWorkspace, renderReleaseBody } from '@aico/git-provider';
import { capEventPayload, type Logger, runLogger } from '@aico/observability';
import {
  approvalNeeded,
  AUDIT_ACTIONS,
  type BusinessAnalystRequirementsOutput,
  candidateTag,
  type ChangelogEntry,
  DEPLOYMENTS_QUEUE,
  type CheckRunStatus,
  type CheckStep,
  type EngineeringLeadTechnicalPlanOutput,
  finalTag,
  insideWindow,
  isReleaseFixTaskKey,
  MAX_CHANGELOG_ENTRIES,
  RELEASE_LOG_MAX_COMMITS,
  nextReleaseVersion,
  nextWindowStart,
  type ProductManagerBacklogOutput,
  type QaTestPlanOutput,
  qualityPolicySchema,
  RELEASE_IMAGE_MAX_BYTES,
  type ReleasePhase,
  deferralRunAfter,
  MODEL_PROVIDER_LABELS,
  type ModelProvider,
  providerSupportsWorkspace,
  type ReleasePolicySnapshot,
  releasePolicySnapshotSchema,
  type GitHubPermission,
  type ReleaseReviewKind,
  type RunFailureDetail,
  type RunFailureReason,
  type Severity,
} from '@aico/shared';
import { buildProductionPayload, cycleReleases, readReleasePolicyOf, releaseEnvironmentSlot, releaseScope, reserveEnvironmentSlot } from '../delivery-rules.ts';
import { describeError } from '../describe-error.ts';
import type { DeploymentOperations, OperationResult, SmokeOutcome } from '../deployments/operations.ts';
import { cancelled, Fatal } from '../fatal.ts';
import { parseTestResults } from '../quality/evidence.ts';
import { runDependencyAudit } from '../quality/audit-run.ts';
import type { CheckRunRecord } from '../quality/check-records.ts';
import { exhaustedProviders } from '../usage-windows.ts';
import { createFixTasks, eligibleFixAgents, fixRoleFor } from './fix-rounds.ts';
import { insertReleaseReport, prepareReleaseReport } from './report.ts';
import { REVIEWER_ROLE, ReleaseReviewRunner, type ReleaseReviewOutcome } from './reviews.ts';
import { checkSupport } from '../check-support.ts';
import { type EngineeringOptions, providerFatal } from '../engineering.ts';
import { GitProviderResolutionError } from '../git-providers.ts';

/**
 * The release run (Phase 6, ADR 0016, analysis section 7): the release task's run, with no model call of its own.
 * Resume check, cut (version, candidate, changelog from trailers, create-only tag), host capacity, release checks at
 * the release commit, the COPY-only release image, the staging blue/green deploy with health, platform probes and smoke
 * tests, the two read-only release reviews, the verdict and a bounded fix round, the production approval rule, the
 * production deploy (freeze and windows read live) and finalization (final tag, GitHub release). Writes Release,
 * CheckRun, Deployment, ReleaseReview and Defect rows as it goes in short transactions; the task, run and job outcome is
 * written by the orchestrator's completion transaction (with `apply` for writes that must be atomic with it).
 */

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;
const LOG_TAIL_BYTES = 8 * 1024;
const DESCRIPTION_MAX = 2000;
/** CR-4: candidate numbers a cut moves past when their tags exist at another commit, before it gives up. */
const MAX_CANDIDATE_TAG_SKIPS = 5;

export interface ReleaseOptions {
  operations: DeploymentOperations;
  /** The sandbox image pinned by digest (release images are built FROM it). */
  baseImage: string;
  /** The platform gateway script copied into every image. */
  gatewayScript: string;
  maxRunningEnvironments: number;
  /** S6-3: WORKER_MAX_ENVIRONMENTS_PER_ORG (default the host's limit); a release waits for a slot of both. */
  maxEnvironmentsPerOrganization?: number;
  /** A capacity-waiting release run is requeued this far ahead (default 5 min). */
  capacityRetryMs?: number;
  /** A frozen production deploy re-checks this far ahead (default 60 min). */
  freezeRetryMs?: number;
  /** While another operation holds an environment, the release run polls this often (default 2 s). */
  environmentPollMs?: number;
  /** The deployments queue (WORKER_DEPLOY_QUEUE): a stop that finds staging busy is left to the lane. */
  deployQueue?: string;
  /** Review call cap (WORKER_REVIEW_CALL_TIMEOUT_SECONDS) and the time kept back before the reviews (Phase 5 P-1). */
  reviewCallTimeoutMs?: number;
  reviewReserveMs?: number;
}

/** What the release run asks completion to do. `apply` runs inside the completion transaction. */
export type ReleaseOutcome =
  | { kind: 'done'; apply?: (tx: Prisma.TransactionClient) => Promise<void>; message: string }
  /**
   * `deferral` (CR-2): the wait comes from a reviewer's usage window. With `signal` (a call hit the rate-limit signal)
   * completion counts it against the REQ-50 cap on consecutive deferrals, like a deferred coding run; a preflight
   * exhaustion (no call) never counts (QA-1). Other waits (capacity, freeze, deploy window) are not deferrals.
   */
  | { kind: 'wait'; delayMs: number; message: string; deferral?: { provider: ModelProvider; signal: boolean } }
  | { kind: 'fix_round'; apply: (tx: Prisma.TransactionClient) => Promise<void> }
  | { kind: 'approval'; apply: (tx: Prisma.TransactionClient) => Promise<void> }
  | {
      kind: 'failed';
      failure: RunFailure;
      detail: RunFailureDetail | null;
      status: 'failed' | 'timed_out' | 'cancelled';
      block: 'agent_unavailable' | null;
      /** ADR 0020: `branch_exists` under provider_refused, the permission under github_permission_missing. */
      reason?: RunFailureReason | null;
      permission?: GitHubPermission | null;
      statusDetail?: string | null;
    };

/**
 * REQ-50 (round-based deferral count): what the release run's reviews round did, when one ran. `deferred`: a reviewer
 * was deferred (preflight exhaustion or a call's rate-limit signal); `signal`: at least one deferral was a call's signal;
 * `completedCall`: at least one reviewer completed a model call. Completion counts a signal round, and resets the count
 * after a round with no signal that either finished (passed, failed or moved on) or completed a call.
 */
export interface ReviewRound {
  deferred: boolean;
  signal: boolean;
  completedCall: boolean;
}

export interface ReleaseRunInput {
  runId: string;
  traceId: string;
  organizationId: string;
  projectId: string;
  taskId: string;
  attempt: number;
  timeoutMs: number;
}

interface ReleaseRow {
  id: string;
  version: string;
  candidate: number;
  tag: string;
  commitSha: string;
  status: string;
  phase: string | null;
  fixRound: number;
  policy: ReleasePolicySnapshot;
  changelog: { entries: ChangelogEntry[]; totalCount: number; omittedEarlierCommits?: number };
  repositoryId: string;
  imageId: string | null;
}

export class ReleasePipeline {
  private readonly reviews: ReleaseReviewRunner;

  constructor(
    private readonly prisma: PrismaClient,
    private readonly store: ArtifactStore,
    private readonly logger: Logger,
    private readonly engineering: EngineeringOptions,
    private readonly release: ReleaseOptions,
  ) {
    this.reviews = new ReleaseReviewRunner({ prisma, artifactStore: store, logger });
  }

  /** The provider of the project's repository (ADR 0020, REQ-25): per organization and GitHub owner. */
  private async providerOf(projectId: string): Promise<GitProvider> {
    const repository = await this.prisma.repository.findUniqueOrThrow({ where: { projectId }, select: { organizationId: true, provider: true, githubOwner: true } });
    return this.engineering.gitProviders.forRepository(repository);
  }

  async run(input: ReleaseRunInput, transport: TransportSet, signal: AbortSignal): Promise<{ outcome: ReleaseOutcome; events: RuntimeEvent[]; reviewRound: ReviewRound | null }> {
    const events: RuntimeEvent[] = [];
    const emit = (type: RuntimeEvent['type'], payload: Record<string, unknown>) => events.push({ type, payload: capEventPayload(payload), at: new Date().toISOString() });
    const deadline = Date.now() + input.timeoutMs;
    const log = runLogger(this.logger, { organizationId: input.organizationId, runId: input.runId, traceId: input.traceId });
    const imgDir = path.join(this.engineering.workspaceRoot, 'img', input.runId);
    let ws: GitWorkspace | null = null;
    let reservation: string | null = null;
    const round: { value: ReviewRound | null } = { value: null };
    try {
      const outcome = await this.pipeline(input, transport, signal, deadline, emit, (w) => (ws = w), imgDir, (id) => (reservation = id), round);
      return { outcome, events, reviewRound: round.value };
    } catch (error) {
      const fatal =
        error instanceof Fatal
          ? error
          : signal.aborted
            ? cancelled()
            : error instanceof GitProviderError || error instanceof GitProviderResolutionError
              ? providerFatal(error, 'A release step failed.')
              : new Fatal({ category: 'tool_error', message: 'A release step failed.', retryable: true }, null);
      const known = error instanceof Fatal || error instanceof GitProviderError || error instanceof GitProviderResolutionError;
      if (!known && !signal.aborted) log.error({ error: describeError(error) }, 'Release run failed');
      return {
        outcome: {
          kind: 'failed',
          failure: fatal.failure,
          detail: fatal.detail,
          status: fatal.status === 'deferred' ? 'failed' : fatal.status,
          block: fatal.block,
          reason: fatal.extra.reason ?? null,
          permission: fatal.extra.permission ?? null,
          statusDetail: fatal.extra.statusDetail ?? null,
        },
        events,
        reviewRound: round.value,
      };
    } finally {
      // A slot reserved for a staging deploy that never happened is given back.
      const reserved = reservation as string | null;
      if (reserved) await this.prisma.$transaction((tx) => releaseEnvironmentSlot(tx, reserved), TX_OPTIONS).catch(() => undefined);
      const workspace = ws as GitWorkspace | null;
      await (workspace ? workspace.remove() : removeWorkspace(this.engineering.workspaceRoot, input.runId)).catch(() => undefined);
      await rm(imgDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** The host's and the organization's environment limits (S6-3). */
  private environmentLimits(): { maxRunningEnvironments: number; maxEnvironmentsPerOrganization?: number } {
    return {
      maxRunningEnvironments: this.release.maxRunningEnvironments,
      ...(this.release.maxEnvironmentsPerOrganization !== undefined ? { maxEnvironmentsPerOrganization: this.release.maxEnvironmentsPerOrganization } : {}),
    };
  }

  private checkTime(deadline: number, signal: AbortSignal): void {
    if (signal.aborted) throw cancelled();
    if (Date.now() >= deadline) throw new Fatal({ category: 'timeout', message: 'The release run timed out.', retryable: true }, null, 'timed_out');
  }

  private async setRelease(releaseId: string, data: Prisma.ReleaseUpdateManyMutationInput): Promise<void> {
    await this.prisma.release.updateMany({ where: { id: releaseId, status: { in: ['building', 'verifying', 'verified'] } }, data });
  }

  private async phase(releaseId: string, phase: ReleasePhase | null): Promise<void> {
    await this.setRelease(releaseId, { phase });
  }

  private async pipeline(
    input: ReleaseRunInput,
    transport: TransportSet,
    signal: AbortSignal,
    deadline: number,
    emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void,
    setWorkspace: (ws: GitWorkspace) => void,
    imgDir: string,
    reserve: (environmentId: string | null) => void,
    round: { value: ReviewRound | null },
  ): Promise<ReleaseOutcome> {
    const policy = await readReleasePolicyOf(this.prisma, input.organizationId);
    // REQ-18, A-20: with the policy off, the release task succeeds without a release.
    if (!policy.enabled) {
      emit('release.skipped', { reason: 'policy_off' });
      return { kind: 'done', message: 'The release policy is off: nothing was released.' };
    }
    const organization = await this.prisma.organization.findUniqueOrThrow({ where: { id: input.organizationId }, select: { qualityPolicy: true } });
    const blockSeverity: Severity = qualityPolicySchema.safeParse(organization.qualityPolicy).data?.blockSeverity ?? 'high';
    const project = await this.prisma.project.findUniqueOrThrow({ where: { id: input.projectId }, select: { name: true } });
    const repository = await this.prisma.repository.findUnique({ where: { projectId: input.projectId } });
    if (!repository || repository.status !== 'ready') {
      throw new Fatal({ category: 'tool_error', message: 'The project has no ready repository to release from.', retryable: false }, 'provider_not_found');
    }
    // C-20, A-4: releases need a repository created from the template (the orchestrator blocks a linked project's
    // release task before it starts; never provisioned here, C-8).
    if (repository.origin === 'linked') {
      throw new Fatal({ category: 'policy_violation', message: 'Releases need a repository created from the project template; this one was linked.', retryable: false }, null);
    }
    const provider = await this.engineering.gitProviders.forRepository(repository);
    // REQ-27: reinstalls the tag-refusing hook on repositories created before Phase 6 (GitHub: protects the target, main).
    await provider.ensureRepository({
      projectId: input.projectId,
      projectName: project.name,
      githubRepositoryId: repository.githubRepositoryId === null ? null : repository.githubRepositoryId.toString(),
      signal,
    });
    const ws = await GitWorkspace.create({
      root: this.engineering.workspaceRoot,
      runId: input.runId,
      remoteUrl: provider.remoteUrl(repository.name),
      protocol: provider.protocol,
      baseBranch: repository.targetBranch,
      authEnv: provider.gitAuthEnv(),
      signal,
    });
    setWorkspace(ws);
    const main = await ws.resolve(ws.remoteBaseRef);

    // ---- Resume check (REQ-25) ----
    const cycle = await cycleReleases(this.prisma, input.taskId);
    const latest = cycle[0];
    if (latest && latest.status === 'verified') {
      const production = await this.prisma.environment.findUnique({ where: { projectId_name: { projectId: input.projectId, name: 'production' } }, select: { currentReleaseId: true } });
      const row = await this.loadRelease(latest.id);
      if (production?.currentReleaseId === latest.id) return this.finalize(input, row, project.name, repository.name, signal, deadline, emit);
      if (latest.commitSha === main) return this.approvalOrProduction(input, row, project.name, signal, deadline, emit);
      await this.setRelease(latest.id, { status: 'superseded', phase: null });
    }
    let candidate: ReleaseRow | null = null;
    if (latest && latest.status === 'building' && latest.phase === 'waiting_for_capacity' && latest.commitSha === main) {
      candidate = await this.loadRelease(latest.id);
    } else {
      // A-6: interrupted candidates are abandoned (their open defects carry over); a fixing one is superseded at the cut.
      for (const row of cycle) {
        if ((row.status === 'building' || row.status === 'verifying') && row.phase !== 'fixing') await this.setRelease(row.id, { status: 'abandoned', phase: null });
      }
      const released = await this.prisma.release.findFirst({ where: { projectId: input.projectId, status: 'released', commitSha: main }, select: { id: true } });
      if (released) return { kind: 'done', message: 'main is already released.' };
    }

    // ---- Reviewer preflight (REQ-23) ----
    const snapshot: ReleasePolicySnapshot = candidate?.policy ?? { ...policy, blockSeverity };
    const reviewers = await this.pickReviewers(input.organizationId, snapshot);
    if (reviewers === 'unsupported') {
      throw new Fatal(
        { category: 'policy_violation', message: 'Codex agents can’t review code yet on this computer, so no model call was made. Move the reviewer to a Claude model, then retry.', retryable: false },
        'provider_unsupported_for_purpose',
      );
    }
    if (reviewers === null) {
      throw new Fatal(
        { category: 'policy_violation', message: 'A required reviewer (an enabled SECURITY or QA agent) is not available.', retryable: false },
        'review_unavailable',
        'failed',
        null,
        'agent_unavailable',
      );
    }

    // ---- Cut (REQ-26, REQ-27) ----
    if (!candidate) {
      const cut = await this.cut(input, ws, { id: repository.id, name: repository.name, git: provider }, main, snapshot, cycle, emit);
      if (!cut) return { kind: 'done', message: 'Nothing changed since the last release.' };
      candidate = cut;
    }

    // ---- Capacity (REQ-27, A-5) ----
    const staging = await this.prisma.$transaction((tx) => ensureEnvironmentRow(tx, { organizationId: input.organizationId, projectId: input.projectId, name: 'staging' }), TX_OPTIONS);
    const before = await this.prisma.environment.findUniqueOrThrow({ where: { id: staging.id }, select: { desiredState: true } });
    const reserved = await this.prisma.$transaction((tx) => reserveEnvironmentSlot(tx, staging.id, this.environmentLimits()), TX_OPTIONS);
    if (!reserved) {
      await this.phase(candidate.id, 'waiting_for_capacity');
      return { kind: 'wait', delayMs: this.release.capacityRetryMs ?? 5 * 60_000, message: 'Every environment slot is taken; the release waits for one.' };
    }
    if (before.desiredState !== 'running') reserve(staging.id);

    // ---- Release checks (REQ-29, REQ-30) ----
    await this.phase(candidate.id, 'checks');
    this.checkTime(deadline, signal);
    await ws.checkoutBranch(branchNameFor('release', Math.min(input.attempt, 9999)), candidate.commitSha);
    const checks = await this.checks(input, ws, candidate, repository, snapshot, deadline, signal, emit);

    // ---- Package (REQ-31, REQ-32) ----
    await this.phase(candidate.id, 'packaging');
    this.checkTime(deadline, signal);
    await this.package(input, ws, candidate, imgDir, deadline, signal, emit);

    // ---- Staging deploy and verification (REQ-42, REQ-48–REQ-52) ----
    await this.phase(candidate.id, 'deploying_staging');
    this.checkTime(deadline, signal);
    const smokeOn = checkSupport(repository).smoke;
    const deploy = await this.deploy(input, candidate, staging.id, signal, deadline, emit, smokeOn ? { workspaceDir: ws.dir, resultsDir: path.join(imgDir, 'smoke'), timeoutMs: this.stepTimeout(deadline) } : null, false);
    reserve(null);
    const smokeTests = await this.recordSmoke(input, candidate, deploy, smokeOn ? null : checkSupport(repository).smokeSkipSummary);
    const cycleIds = [candidate.id, ...cycle.map((c) => c.id).filter((id) => id !== candidate.id)];
    if (deploy.status === 'failed' || deploy.status === 'rolled_back') {
      if (deploy.status === 'failed' && deploy.infrastructure) {
        throw new Fatal({ category: 'tool_error', message: deploy.message, retryable: true }, deploy.detail === 'release_image_missing' ? 'release_image_missing' : 'deploy_infrastructure');
      }
      await this.recordSmokeDefects(input, candidate, repository.id, cycleIds, deploy);
    } else {
      // REQ-63: smoke defects of earlier candidates are fixed once the same checks pass.
      await this.prisma.defect.updateMany({ where: { releaseId: { in: cycleIds }, source: 'smoke', status: 'open' }, data: { status: 'fixed', resolvedAt: new Date(), resolvedByRunId: input.runId } });
      // ---- Reviews (REQ-53–REQ-58) ----
      await this.phase(candidate.id, 'reviewing');
      const deferral = await this.runReviews(input, transport, ws, candidate, repository.id, cycleIds, snapshot, reviewers, checks, smokeTests, signal, deadline, round);
      if (deferral) {
        // REQ-47: a reviewer's usage window is exhausted: the release waits for the reset (attempt refunded), never fails.
        await this.setRelease(candidate.id, { phase: 'waiting_for_usage_window', waitingProvider: deferral.info.provider });
        const now = new Date();
        return {
          kind: 'wait',
          delayMs: deferralRunAfter(deferral.info.resetsAt, now).getTime() - now.getTime(),
          message: `The reviews wait for the ${MODEL_PROVIDER_LABELS[deferral.info.provider]} usage window to reset.`,
          deferral: { provider: deferral.info.provider, signal: deferral.signal },
        };
      }
    }

    // ---- Verdict and fix round (REQ-59–REQ-64) ----
    return this.verdict(input, candidate, cycleIds, snapshot, project.name, signal, deadline, emit);
  }

  private stepTimeout(deadline: number): number {
    return Math.max(1_000, Math.min(this.engineering.stepTimeoutMs ?? 300_000, deadline - Date.now()));
  }

  private async loadRelease(id: string): Promise<ReleaseRow> {
    const row = await this.prisma.release.findUniqueOrThrow({ where: { id } });
    return {
      id: row.id,
      version: row.version,
      candidate: row.candidate,
      tag: row.tag,
      commitSha: row.commitSha,
      status: row.status,
      phase: row.phase,
      fixRound: row.fixRound,
      policy: (releasePolicySnapshotSchema.safeParse(row.policy).data as ReleasePolicySnapshot | undefined) ?? (row.policy as ReleasePolicySnapshot),
      changelog: row.changelog as ReleaseRow['changelog'],
      repositoryId: row.repositoryId,
      imageId: row.imageId,
    };
  }

  /**
   * Phase 5's reviewer rule (REQ-23): the oldest usable SECURITY and QA agents, when enabled. Phase 7: no dollar filter;
   * only agents whose provider can review (A-1: not Codex), preferring one whose provider is not exhausted (an exhausted
   * one is still picked: the reviews wait for its reset, REQ-47). `unsupported` when only Codex reviewers exist.
   */
  private async pickReviewers(organizationId: string, policy: ReleasePolicySnapshot): Promise<Partial<Record<ReleaseReviewKind, { agentId: string }>> | null | 'unsupported'> {
    const picked: Partial<Record<ReleaseReviewKind, { agentId: string }>> = {};
    const wanted: ReleaseReviewKind[] = [...(policy.securityReview ? (['security_readiness'] as const) : []), ...(policy.qaVerification ? (['qa_verification'] as const) : [])];
    const exhausted = await exhaustedProviders(this.prisma);
    for (const kind of wanted) {
      const candidates = await this.prisma.agent.findMany({
        where: { organizationId, role: REVIEWER_ROLE[kind], enabled: true, archivedAt: null, suspendedAt: null, currentConfigVersionId: { not: null } },
        orderBy: { id: 'asc' },
        select: { id: true, currentConfigVersion: { select: { provider: true } } },
      });
      const able = candidates.filter((a) => a.currentConfigVersion && providerSupportsWorkspace(a.currentConfigVersion.provider, 'read'));
      if (able.length === 0) return candidates.length > 0 ? 'unsupported' : null;
      const choice = able.find((a) => !exhausted.has(a.currentConfigVersion?.provider ?? 'anthropic')) ?? able[0];
      if (!choice) return null;
      picked[kind] = { agentId: choice.id };
    }
    return picked;
  }

  // ---- Cut ----

  private async cut(
    input: ReleaseRunInput,
    ws: GitWorkspace,
    repository: { id: string; name: string; git: GitProvider },
    main: string,
    snapshot: ReleasePolicySnapshot,
    cycle: Awaited<ReturnType<typeof cycleReleases>>,
    emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void,
  ): Promise<ReleaseRow | null> {
    const base = await this.prisma.release.findFirst({ where: { projectId: input.projectId, status: 'released' }, orderBy: { releasedAt: 'desc' }, select: { id: true, version: true, commitSha: true } });
    if (base?.commitSha === main) return null;
    const { entries: log, omittedEarlierCommits } = await ws.releaseLog(base?.commitSha ?? null, main, RELEASE_LOG_MAX_COMMITS);
    const taskIds = [...new Set(log.flatMap((e) => (e.taskId ? [e.taskId] : [])))];
    const tasks = await this.prisma.task.findMany({ where: { id: { in: taskIds }, projectId: input.projectId }, select: { id: true, delegationKey: true, assigneeRole: true, title: true } });
    const byId = new Map(tasks.map((t) => [t.id, t]));
    const prs = await this.prisma.pullRequest.findMany({ where: { projectId: input.projectId, taskId: { in: tasks.map((t) => t.id) } }, select: { taskId: true, number: true, title: true } });
    // A-34: entries of this project's tasks only, in commit order; ids of other projects are ignored.
    const all: ChangelogEntry[] = log.flatMap((e) => {
      const task = e.taskId ? byId.get(e.taskId) : undefined;
      if (!task) return [];
      const pr = prs.find((p) => p.taskId === task.id && p.number === e.pullRequestNumber) ?? null;
      return [{ taskId: task.id, taskKey: task.delegationKey, role: task.assigneeRole, title: task.title.slice(0, 500), pullRequestNumber: e.pullRequestNumber, pullRequestTitle: pr?.title.slice(0, 500) ?? null, commitSha: e.sha }];
    });
    if (base && all.length === 0 && omittedEarlierCommits === 0) return null;
    // Unread earlier commits may hold feature tasks: only a fully read range can be a fix-only (patch) release.
    const version = nextReleaseVersion(base?.version ?? null, all.length > 0 && omittedEarlierCommits === 0 && all.every((e) => isReleaseFixTaskKey(e.taskKey)));
    const fixRound = cycle.length > 0 && !['build_failed', 'verification_failed', 'rejected', 'released'].includes(cycle[0]?.status ?? '') ? Math.max(...cycle.map((c) => c.fixRound)) : 0;
    const max = await this.prisma.release.aggregate({ where: { projectId: input.projectId, version }, _max: { candidate: true } });
    let candidate = (max._max.candidate ?? 0) + 1;
    let tag = candidateTag(version, candidate);
    // CR-4: the tag is created before the Release row. An existing tag at `main` (a cut that crashed after it) is adopted by
    // createTag; one at another commit has no row (the candidate number is above every row's), so the cut moves on to the
    // next candidate number, a bounded number of times.
    for (let skipped = 0; ; skipped++) {
      try {
        await repository.git.createTag({ name: repository.name, tag, sha: main });
        break;
      } catch (error) {
        // CR-6: only a tag at another commit moves on; any other refusal (a revoked token) fails the cut at once.
        if (!(error instanceof GitProviderError && error.failure === 'provider_refused' && error.reason === 'tag_conflict') || skipped + 1 >= MAX_CANDIDATE_TAG_SKIPS) throw error;
        this.logger.warn({ organizationId: input.organizationId, runId: input.runId, traceId: input.traceId, tag }, 'A candidate tag without a release exists at another commit; using the next candidate number');
        candidate += 1;
        tag = candidateTag(version, candidate);
      }
    }
    const changelog = { entries: all.slice(0, MAX_CHANGELOG_ENTRIES), totalCount: all.length, ...(omittedEarlierCommits > 0 ? { omittedEarlierCommits } : {}) };
    const created = await this.prisma.$transaction(async (tx) => {
      // A fixing candidate of this cycle is replaced by its successor (its open defects carry over).
      for (const row of cycle) if (row.status === 'verifying' && row.phase === 'fixing') await tx.release.updateMany({ where: { id: row.id, status: 'verifying' }, data: { status: 'superseded', phase: null } });
      return tx.release.create({
        data: {
          organizationId: input.organizationId,
          projectId: input.projectId,
          repositoryId: repository.id,
          taskId: input.taskId,
          runId: input.runId,
          version,
          candidate,
          tag,
          commitSha: main,
          baseReleaseId: base?.id ?? null,
          status: 'building',
          phase: 'checks',
          policy: snapshot as unknown as Prisma.InputJsonObject,
          changelog: changelog as unknown as Prisma.InputJsonObject,
          fixRound: Math.min(fixRound, 2),
        },
        select: { id: true },
      });
    }, TX_OPTIONS);
    emit('release.cut', { releaseId: created.id, version, candidate, tag, commitSha: main, entryCount: all.length, fixRound });
    return this.loadRelease(created.id);
  }

  // ---- Checks ----

  private async storeCheckRun(input: ReleaseRunInput, row: CheckRunRecord, timeoutMs: number | null, emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void): Promise<string> {
    const checkRunId = uuidv7();
    const logKey = checkLogStorageKey({ organizationId: input.organizationId, projectId: input.projectId, checkRunId });
    let stored: { sha256: string; size: number };
    try {
      stored = await this.store.put(logKey, row.log);
    } catch {
      throw new Fatal({ category: 'storage_error', message: 'A check log could not be saved; the task will be retried.', retryable: true }, null);
    }
    const limit = Math.max(1, Math.round((this.engineering.stepTimeoutMs ?? 300_000) / 1000));
    await this.prisma.checkRun.create({
      data: {
        id: checkRunId,
        organizationId: input.organizationId,
        projectId: input.projectId,
        pullRequestId: null,
        releaseId: row.releaseId ?? null,
        runId: input.runId,
        headSha: row.head,
        step: row.step,
        status: row.status,
        trigger: 'release',
        durationMs: Math.max(0, Math.round(row.durationMs)),
        exitCode: row.exitCode,
        timeoutSeconds: timeoutMs === null ? null : Math.min(Math.max(1, Math.round(timeoutMs / 1000)), limit),
        stepLimitSeconds: timeoutMs === null ? null : limit,
        logKey,
        logSha256: stored.sha256,
        logSizeBytes: stored.size,
        logTruncated: row.logTruncated,
        summary: row.summary.slice(0, 500),
      },
    });
    emit('check.finished', { checkRunId, step: row.step, status: row.status, durationMs: row.durationMs, exitCode: row.exitCode, trigger: 'release', sha: row.head });
    return checkRunId;
  }

  private async buildFailed(releaseId: string, message: string, step: CheckStep): Promise<never> {
    await this.setRelease(releaseId, { status: 'build_failed', phase: null, failureDetail: 'release_build_failed', verdict: 'failed' });
    throw new Fatal({ category: 'tool_error', message, retryable: false }, 'release_build_failed', 'failed', step);
  }

  private async checks(
    input: ReleaseRunInput,
    ws: GitWorkspace,
    release: ReleaseRow,
    repository: { id: string; origin: 'created' | 'linked'; templateVersion: number | null; checkCapabilities: unknown },
    snapshot: ReleasePolicySnapshot,
    deadline: number,
    signal: AbortSignal,
    emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void,
  ): Promise<{ results: { step: CheckStep; status: CheckRunStatus }[]; auditSummary: { advisories: number; blocking: number } }> {
    const results: { step: CheckStep; status: CheckRunStatus }[] = [];
    for (const step of ['install', 'build', 'lint', 'test'] as const) {
      this.checkTime(deadline, signal);
      const support = checkSupport(repository);
      if (step === 'lint' && !support.lint) {
        const summary = support.lintSkipSummary;
        await this.storeCheckRun(input, { pullRequestId: null, releaseId: release.id, head: release.commitSha, step, status: 'skipped', trigger: 'release', durationMs: 0, exitCode: null, timeoutSeconds: null, log: Buffer.from(`${summary}\n`), logTruncated: false, summary }, null, emit);
        results.push({ step, status: 'skipped' });
        continue;
      }
      const timeoutMs = this.stepTimeout(deadline);
      const outcome = await this.engineering.sandbox.run({ step, workspaceDir: ws.dir, runId: input.runId, signal, timeoutMs }).catch(() => null);
      if (!outcome) throw new Fatal({ category: 'tool_error', message: 'The sandbox could not start.', retryable: true }, 'check_infrastructure', 'failed', step);
      if (outcome.aborted || signal.aborted) throw cancelled();
      await this.storeCheckRun(
        input,
        { pullRequestId: null, releaseId: release.id, head: release.commitSha, step, status: outcome.status, trigger: 'release', durationMs: outcome.durationMs, exitCode: outcome.exitCode, timeoutSeconds: Math.round(timeoutMs / 1000), log: outcome.log, logTruncated: outcome.logTruncated, summary: outcome.summary },
        timeoutMs,
        emit,
      );
      results.push({ step, status: outcome.status });
      if (outcome.status === 'error') throw new Fatal({ category: 'tool_error', message: `${step} could not run in the sandbox.`, retryable: true }, 'check_infrastructure', 'failed', step);
      if (outcome.status !== 'passed') {
        emit('release.checks_finished', { releaseId: release.id, checkCount: results.length, failedStep: step, status: 'failed' });
        await this.buildFailed(release.id, `${step} ${outcome.status === 'timed_out' ? 'timed out' : 'failed'} at the release commit.`, step);
      }
    }
    this.checkTime(deadline, signal);
    const audit = await runDependencyAudit(
      { prisma: this.prisma, artifactStore: this.store, sandbox: this.engineering.sandbox, stepTimeoutMs: this.engineering.stepTimeoutMs ?? 300_000, storeCheckRun: (row) => this.storeCheckRun(input, row, null, emit) },
      { organizationId: input.organizationId, projectId: input.projectId, taskId: input.taskId, runId: input.runId, policy: { audit: true, blockSeverity: snapshot.blockSeverity } },
      ws,
      { pullRequestId: null, releaseId: release.id, repositoryId: repository.id, head: release.commitSha, trigger: 'release', deadline, signal, emit },
    );
    if (audit.error) throw new Fatal({ category: 'tool_error', message: 'The dependency audit could not run and no recent result exists.', retryable: true }, 'check_infrastructure', 'failed', 'audit');
    // S-18: open advisories do not fail the release; they are risk for the production approval rule.
    await this.prisma.release.update({ where: { id: release.id }, data: { auditFingerprints: audit.fingerprints.slice(0, 200) } });
    results.push({ step: 'audit', status: audit.blockingIds.length > 0 ? 'failed' : 'passed' });
    emit('release.checks_finished', { releaseId: release.id, checkCount: results.length, status: 'passed', blockingAdvisoryCount: audit.blockingIds.length });
    return { results, auditSummary: { advisories: audit.fingerprints.length, blocking: audit.blockingIds.length } };
  }

  // ---- Package ----

  private async package(input: ReleaseRunInput, ws: GitWorkspace, release: ReleaseRow, imgDir: string, deadline: number, signal: AbortSignal, emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void): Promise<void> {
    const started = Date.now();
    const log = new CappedLog();
    const record = async (status: CheckRunStatus, summary: string) => {
      await this.storeCheckRun(input, { pullRequestId: null, releaseId: release.id, head: release.commitSha, step: 'package', status, trigger: 'release', durationMs: Date.now() - started, exitCode: null, timeoutSeconds: null, log: log.toBuffer(), logTruncated: log.truncated, summary }, null, emit);
    };
    const contextDir = path.join(imgDir, 'ctx');
    await rm(contextDir, { recursive: true, force: true });
    await mkdir(contextDir, { recursive: true, mode: 0o755 });
    const projectId = input.projectId;
    const assembled = await assembleImageContext({ workspaceDir: ws.dir, contextDir, gatewayScript: this.release.gatewayScript, baseImage: this.release.baseImage, revision: release.commitSha, version: `${release.version}-rc.${release.candidate}`, projectId });
    if (!assembled.ok) {
      log.write(`${assembled.reason}\n`);
      await record('failed', assembled.reason.slice(0, 500));
      await this.buildFailed(release.id, assembled.reason, 'package');
    }
    log.write(`context: ${assembled.ok ? assembled.files : 0} build output files copied\n`);
    const install = this.engineering.sandbox.runtimeInstall ? await this.engineering.sandbox.runtimeInstall({ appDir: path.join(contextDir, 'app'), runId: input.runId, signal, timeoutMs: this.stepTimeout(deadline) }) : null;
    if (install) log.write(install.log);
    if (signal.aborted) throw cancelled();
    if (install && install.status !== 'passed') {
      await record('error', `The offline runtime install did not complete: ${install.summary}`.slice(0, 500));
      throw new Fatal({ category: 'tool_error', message: 'The release image could not be assembled (offline runtime install).', retryable: true }, 'deploy_infrastructure', 'failed', 'package');
    }
    const manifest = await buildManifest(contextDir);
    const manifestKey = phase6StorageKey('release-manifest', { organizationId: input.organizationId, projectId, id: release.id });
    const storedManifest = await this.store.put(manifestKey, Buffer.from(JSON.stringify(manifest), 'utf8')).catch(() => null);
    const built = await this.release.operations.runner.buildImage({ contextDir, tag: `localhost/aico/${projectId}:${release.version}-rc.${release.candidate}`, runId: input.runId, signal, timeoutMs: this.stepTimeout(deadline) });
    log.write(built.log);
    if (signal.aborted) throw cancelled();
    if (built.status !== 'built') {
      await record('error', built.summary);
      throw new Fatal({ category: 'tool_error', message: `The release image could not be built: ${built.summary}`, retryable: true }, 'deploy_infrastructure', 'failed', 'package');
    }
    if (built.sizeBytes > RELEASE_IMAGE_MAX_BYTES) {
      await this.release.operations.runner.removeImage(built.imageId);
      await record('failed', `The image is ${built.sizeBytes} bytes, over the 1 GiB limit.`);
      await this.buildFailed(release.id, 'The release image is larger than 1 GiB.', 'package');
    }
    await record('passed', `Built ${built.imageId.slice(0, 19)} (${built.sizeBytes} bytes, ${manifest.totalCount} files).`);
    await this.setRelease(release.id, {
      imageId: built.imageId,
      imageRef: `localhost/aico/${projectId}:${release.version}-rc.${release.candidate}`,
      imageSizeBytes: built.sizeBytes,
      ...(storedManifest ? { manifestKey, manifestSha256: storedManifest.sha256, manifestSizeBytes: storedManifest.size } : {}),
      status: 'verifying',
      phase: 'deploying_staging',
    });
    release.imageId = built.imageId;
    emit('release.packaged', { releaseId: release.id, imageId: built.imageId, sizeBytes: built.sizeBytes });
  }

  // ---- Deploy ----

  /** A pipeline deployment (REQ-42, REQ-69): its row and audit (system actor), then the shared operation. */
  private async deploy(
    input: ReleaseRunInput,
    release: ReleaseRow,
    environmentId: string,
    signal: AbortSignal,
    deadline: number,
    emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void,
    smoke: { workspaceDir: string; resultsDir: string; timeoutMs: number } | null,
    production: boolean,
  ): Promise<OperationResult> {
    const deployment = await this.prisma.$transaction(async (tx) => {
      const env = await tx.environment.findUniqueOrThrow({ where: { id: environmentId }, select: { currentReleaseId: true, name: true } });
      const row = await tx.deployment.create({
        data: { organizationId: input.organizationId, projectId: input.projectId, environmentId, releaseId: release.id, fromReleaseId: env.currentReleaseId, action: 'deploy', trigger: 'release_pipeline', status: 'queued' },
        select: { id: true },
      });
      await tx.auditLog.create({
        data: {
          organizationId: input.organizationId,
          actorUserId: null,
          action: AUDIT_ACTIONS.DEPLOYMENT_REQUESTED,
          targetType: 'deployment',
          targetId: row.id,
          metadata: { projectId: input.projectId, action: 'deploy', environment: env.name, environmentId, releaseId: release.id, trigger: 'release_pipeline', status: 'queued' },
        },
      });
      return row;
    }, TX_OPTIONS);
    let settled = false;
    try {
      for (;;) {
        const result = await this.release.operations.execute(deployment.id, { signal, runId: input.runId, smoke, postSwitchCheck: production, emit });
        if (result.status !== 'busy') {
          if (result.status === 'cancelled') throw cancelled();
          settled = true;
          return result;
        }
        // Another operation (a manual one) holds the environment: wait for it within the run's deadline.
        this.checkTime(deadline, signal);
        await new Promise((resolve) => setTimeout(resolve, this.release.environmentPollMs ?? 2_000));
      }
    } finally {
      // CR-2: a row this run never started (cancelled or timed out while busy, or `execute` threw before marking it running)
      // must not stay queued: requestDeployment would refuse every later operation with DEPLOYMENT_IN_PROGRESS.
      if (!settled) await this.abandonQueuedDeployment(deployment.id, signal.aborted);
    }
  }

  /** Ends a deployment row that never left `queued` (cancelled; `interrupted` unless the run was cancelled). No-op otherwise. */
  private async abandonQueuedDeployment(deploymentId: string, aborted: boolean): Promise<void> {
    await this.prisma.deployment
      .updateMany({ where: { id: deploymentId, status: 'queued' }, data: { status: 'cancelled', phase: null, failureDetail: aborted ? null : 'interrupted', finishedAt: new Date() } })
      .catch((error: unknown) => this.logger.warn({ deploymentId, error: describeError(error) }, 'Could not end a queued deployment'));
  }

  /** The smoke CheckRun (REQ-50): the step's result, or `skipped` on template v1/v2 (A-21). Returns the parsed test names. */
  /** `skippedSummary`: why the repository has no smoke tests (null when it has). */
  private async recordSmoke(input: ReleaseRunInput, release: ReleaseRow, deploy: OperationResult, skippedSummary: string | null): Promise<{ name: string; status: string }[]> {
    const noop = () => undefined;
    if (skippedSummary !== null) {
      if (deploy.status === 'succeeded' || (deploy.status === 'failed' && deploy.detail === 'smoke_failed')) {
        const summary = skippedSummary;
        await this.storeCheckRun(input, { pullRequestId: null, releaseId: release.id, head: release.commitSha, step: 'smoke', status: 'skipped', trigger: 'release', durationMs: 0, exitCode: null, timeoutSeconds: null, log: Buffer.from(`${summary}\n`), logTruncated: false, summary }, null, noop);
      }
      return [];
    }
    const smoke: SmokeOutcome | null = deploy.status === 'succeeded' || deploy.status === 'failed' ? deploy.smoke : null;
    if (!smoke) return [];
    await this.storeCheckRun(
      input,
      { pullRequestId: null, releaseId: release.id, head: release.commitSha, step: 'smoke', status: smoke.result.status, trigger: 'release', durationMs: smoke.result.durationMs, exitCode: smoke.result.exitCode, timeoutSeconds: null, log: smoke.result.log, logTruncated: smoke.result.logTruncated, summary: smoke.result.summary },
      null,
      noop,
    );
    const parsed = parseTestResults(smoke.resultsBytes);
    return parsed ? parsed.files.flatMap((f) => f.tests.map((t) => ({ name: t.name, status: t.status, file: f.file }))) : [];
  }

  /** REQ-51, A-28: one `smoke` defect per failing probe or smoke test (or one for the whole step when unparseable). */
  private async recordSmokeDefects(input: ReleaseRunInput, release: ReleaseRow, repositoryId: string, cycleIds: string[], deploy: OperationResult): Promise<void> {
    if (deploy.status !== 'failed') return;
    const tail = deploy.smoke ? logTail(deploy.smoke.result.log, LOG_TAIL_BYTES) : '';
    const inert = (text: string) => `Log tail (untrusted output, shown as text):\n${text}`.slice(-DESCRIPTION_MAX);
    const items: { category: string; title: string; path: string | null; description: string }[] = [];
    if (deploy.detail === 'health_failed') items.push({ category: 'health', title: 'The release did not become healthy (GET /__aico/health)', path: null, description: deploy.failures.map((f) => f.detail).join('\n').slice(0, DESCRIPTION_MAX) || 'The health probe did not answer 200 within 60 s.' });
    if (deploy.detail === 'probes_failed') {
      for (const f of deploy.failures) {
        items.push(
          f.probe === 'index'
            ? { category: 'index', title: 'GET / does not serve the web app', path: null, description: f.detail.slice(0, DESCRIPTION_MAX) }
            : { category: 'api_health', title: 'GET /api/health does not answer {"status":"ok"}', path: null, description: f.detail.slice(0, DESCRIPTION_MAX) },
        );
      }
    }
    if (deploy.detail === 'smoke_failed' && deploy.smoke) {
      const parsed = parseTestResults(deploy.smoke.resultsBytes);
      const failing = parsed ? parsed.files.flatMap((f) => f.tests.filter((t) => t.status === 'failed').map((t) => ({ file: f.file, name: t.name }))) : [];
      if (failing.length === 0) items.push({ category: 'smoke_test', title: 'The smoke tests failed', path: null, description: inert(tail) });
      for (const t of failing.slice(0, 20)) items.push({ category: 'smoke_test', title: `Smoke test failed: ${t.name}`.slice(0, 200), path: t.file.startsWith('smoke/') ? t.file.slice(0, 500) : null, description: inert(tail) });
    }
    if (items.length === 0) return;
    await this.prisma.$transaction(async (tx) => {
      for (const item of items) {
        const fingerprint = createHash('sha256').update(`smoke|${item.category}|${item.path ?? ''}|${item.title.toLowerCase()}`).digest('hex');
        const open = await tx.defect.findFirst({ where: { releaseId: { in: cycleIds }, source: 'smoke', status: 'open', fingerprint }, select: { id: true } });
        if (open) continue;
        await tx.defect.create({
          data: {
            organizationId: input.organizationId,
            projectId: input.projectId,
            repositoryId,
            taskId: input.taskId,
            runId: input.runId,
            releaseId: release.id,
            source: 'smoke',
            severity: 'high',
            category: item.category,
            title: item.title,
            description: item.description,
            recommendation: 'Make the release pass this check on staging (the platform probes, or the template smoke tests).',
            path: item.path,
            fingerprint,
            blocking: true,
            remediable: true,
            round: release.candidate,
          },
        });
      }
    }, TX_OPTIONS);
  }

  // ---- Reviews ----

  private async runReviews(
    input: ReleaseRunInput,
    transport: TransportSet,
    ws: GitWorkspace,
    release: ReleaseRow,
    repositoryId: string,
    cycleIds: string[],
    snapshot: ReleasePolicySnapshot,
    reviewers: Partial<Record<ReleaseReviewKind, { agentId: string }>>,
    checks: { results: { step: CheckStep; status: CheckRunStatus }[]; auditSummary: { advisories: number; blocking: number } },
    smokeTests: { name: string; status: string }[],
    signal: AbortSignal,
    deadline: number,
    round: { value: ReviewRound | null },
  ): Promise<{ info: RateLimitInfo; signal: boolean } | null> {
    const kinds: ReleaseReviewKind[] = ['security_readiness', 'qa_verification'];
    const enabled = (kind: ReleaseReviewKind) => (kind === 'security_readiness' ? snapshot.securityReview : snapshot.qaVerification);
    for (const kind of kinds) if (!enabled(kind)) await this.reviews.skip(kind, { organizationId: input.organizationId, projectId: input.projectId, releaseId: release.id, releaseRunId: input.runId, candidate: release.candidate });
    const active = kinds.filter(enabled);
    if (active.length === 0) return null;
    const callTimeout = this.release.reviewCallTimeoutMs ?? 600_000;
    if (deadline - Date.now() < 2 * callTimeout + (this.release.reviewReserveMs ?? 300_000)) {
      throw new Fatal({ category: 'timeout', message: 'Too little of the release run was left for the reviews; the task will be retried.', retryable: true }, 'review_unavailable', 'timed_out');
    }
    const exportDir = path.join(this.engineering.workspaceRoot, 'rv', input.runId);
    await rm(exportDir, { recursive: true, force: true });
    try {
      const trackedFiles = await ws.exportTree(release.commitSha, exportDir);
      const inputs = await this.reviewInputs(input, release, snapshot, checks, smokeTests, [...trackedFiles.keys()]);
      const siblings = new AbortController();
      const reviewSignal = AbortSignal.any([signal, siblings.signal]);
      const outcomes: (ReleaseReviewOutcome & { completedCall?: boolean })[] = await Promise.all(
        active.map(async (kind) => {
          const outcome = await this.reviews.run(
            kind,
            reviewers[kind] as { agentId: string },
            {
              releaseRunId: input.runId,
              traceId: input.traceId,
              organizationId: input.organizationId,
              projectId: input.projectId,
              repositoryId,
              taskId: input.taskId,
              attempt: input.attempt,
              releaseId: release.id,
              candidate: release.candidate,
              cycleReleaseIds: cycleIds,
              blockSeverity: snapshot.blockSeverity,
              objective: `Review release ${release.tag} of the project at commit ${release.commitSha.slice(0, 12)}.`,
              exportDir,
              trackedFiles,
              inputs: inputs.common,
              kindInputs: { security_readiness: inputs.security, qa_verification: inputs.qa },
              reference: inputs.reference,
              reviewCallTimeoutMs: callTimeout,
              deadline,
              signal: reviewSignal,
              ownerCancelled: () => signal.aborted && signal.reason === 'owner_cancel',
              siblingStopped: () => siblings.signal.aborted && !signal.aborted,
            },
            transport,
          );
          if (outcome.kind !== 'done' && outcome.kind !== 'cancelled') siblings.abort('sibling_review_failed');
          return outcome;
        }),
      );
      if (signal.aborted) throw cancelled();
      // REQ-50: recorded before any outcome below throws, so a failed round counts as finished.
      round.value = {
        deferred: outcomes.some((o) => o.kind === 'deferred'),
        signal: outcomes.some((o) => o.kind === 'deferred' && o.signal),
        completedCall: outcomes.some((o) => o.completedCall === true),
      };
      if (outcomes.some((o) => o.kind === 'unsupported')) {
        throw new Fatal(
          { category: 'policy_violation', message: 'Codex agents can’t review code yet on this computer, so no model call was made. Move the reviewer to a Claude model, then retry.', retryable: false },
          'provider_unsupported_for_purpose',
        );
      }
      const deferrals = outcomes.filter((o): o is Extract<ReleaseReviewOutcome, { kind: 'deferred' }> => o.kind === 'deferred');
      const deferred = deferrals.find((o) => o.signal) ?? deferrals[0];
      if (deferred) return { info: deferred.deferral, signal: deferred.signal };
      const blocked = outcomes.find((o): o is Extract<ReleaseReviewOutcome, { kind: 'unavailable' }> => o.kind === 'unavailable');
      if (blocked) {
        throw new Fatal({ category: 'tool_error', message: 'A release reviewer was unavailable (disabled, archived or suspended).', retryable: false }, 'review_unavailable', 'failed', null, blocked.block);
      }
      if (outcomes.some((o) => o.kind === 'too_large')) throw new Fatal({ category: 'validation_error', message: "The release review prompt is too large for the reviewer's token limit.", retryable: false }, 'review_unavailable');
      if (outcomes.some((o) => o.kind === 'invalid')) throw new Fatal({ category: 'validation_error', message: 'A release review output was invalid, also after its correction.', retryable: false }, 'review_invalid');
      if (outcomes.some((o) => o.kind === 'failed')) throw new Fatal({ category: 'tool_error', message: 'A release review call failed; the task will be retried.', retryable: true }, 'review_unavailable');
      if (outcomes.some((o) => o.kind === 'cancelled')) throw cancelled();
      return null;
    } finally {
      await rm(exportDir, { recursive: true, force: true }).catch(() => undefined);
    }
  }

  /** The review inputs (REQ-56), all inert JSON in `<handoff>`; each review caps them at 128 KB. */
  private async reviewInputs(
    input: ReleaseRunInput,
    release: ReleaseRow,
    snapshot: ReleasePolicySnapshot,
    checks: { results: { step: CheckStep; status: CheckRunStatus }[]; auditSummary: { advisories: number; blocking: number } },
    smokeTests: { name: string; status: string }[],
    files: string[],
  ) {
    const latest = async <T>(kind: 'requirements' | 'backlog' | 'technical_plan' | 'test_plan'): Promise<T | null> => {
      const row = await this.prisma.artifact.findFirst({ where: { projectId: input.projectId, kind }, orderBy: { id: 'desc' }, select: { storageKey: true, sha256: true, sizeBytes: true } });
      if (!row) return null;
      try {
        return JSON.parse((await this.store.get(row.storageKey, row.sha256, { expectedSize: row.sizeBytes })).toString('utf8')) as T;
      } catch {
        return null;
      }
    };
    const requirements = await latest<BusinessAnalystRequirementsOutput>('requirements');
    const backlog = await latest<ProductManagerBacklogOutput>('backlog');
    const plan = await latest<EngineeringLeadTechnicalPlanOutput>('technical_plan');
    const testPlan = await latest<QaTestPlanOutput>('test_plan');
    const must: { id: string; statement: string; acceptanceCriteria: string[] }[] = [
      ...(requirements?.functionalRequirements ?? []).filter((r) => r.priority === 'must').map((r) => ({ id: r.id, statement: r.statement, acceptanceCriteria: [] as string[] })),
      ...(requirements?.userStories ?? []).map((s) => ({ id: s.id, statement: `As ${s.asA}, I want ${s.iWant}, so that ${s.soThat}`, acceptanceCriteria: s.acceptanceCriteria })),
      ...(backlog?.epics ?? []).flatMap((e) => e.stories.filter((s) => s.priority === 'must').map((s) => ({ id: s.id, statement: s.title, acceptanceCriteria: s.acceptanceCriteria }))),
    ];
    const traceIds = [
      ...(requirements?.userStories ?? []).map((s) => s.id),
      ...(requirements?.functionalRequirements ?? []).map((r) => r.id),
      ...(requirements?.nonFunctionalRequirements ?? []).map((r) => r.id),
      ...(backlog?.epics ?? []).flatMap((e) => e.stories.map((s) => s.id)),
    ];
    const changelogTasks = release.changelog.entries.map((e) => e.taskId);
    const prs = await this.prisma.pullRequest.findMany({
      where: { projectId: input.projectId, taskId: { in: changelogTasks }, status: 'merged' },
      select: { number: true, title: true, task: { select: { delegationKey: true, traceIds: true } }, reviews: { where: { kind: 'qa' }, orderBy: { id: 'desc' }, take: 1, select: { verdict: true } } },
    });
    const accepted = await this.prisma.defect.findMany({
      where: { projectId: input.projectId, source: { in: ['security_review', 'release_security_review', 'secrets', 'audit'] }, status: { in: ['accepted', 'wont_fix'] } },
      select: { severity: true, title: true, status: true, source: true },
      take: 100,
    });
    const common = {
      release: { version: release.version, candidate: release.candidate, tag: release.tag, commitSha: release.commitSha },
      changelog: release.changelog.entries.map((e) => ({ taskKey: e.taskKey, role: e.role, title: e.title, pullRequestNumber: e.pullRequestNumber })),
      policy: { productionApproval: snapshot.productionApproval, blockSeverity: snapshot.blockSeverity },
      checks: checks.results,
      audit: checks.auditSummary,
      smokeTests: smokeTests.map((t) => t.name),
      smokeResults: smokeTests,
    };
    return {
      common,
      qa: {
        mustIds: must,
        traceIds,
        testCaseIds: (testPlan?.testCases ?? []).map((c) => c.id),
        testCases: (testPlan?.testCases ?? []).map((c) => ({ id: c.id, title: c.title, traceIds: c.traceIds, type: c.type })),
        pullRequests: prs.map((p) => ({ number: p.number, title: p.title, taskKey: p.task.delegationKey, traceIds: p.task.traceIds, qaReview: p.reviews[0]?.verdict ?? null })),
      },
      security: {
        nonFunctional: plan?.nonFunctional ?? [],
        repositoryFiles: files.slice(0, 2000),
        acceptedSecurityDefects: accepted,
      },
      reference: {
        traceIds,
        mustIds: must.map((m) => m.id),
        mustStatements: new Map(must.map((m) => [m.id, m.statement])),
        smokeTests: smokeTests.map((t) => t.name),
        testCaseIds: (testPlan?.testCases ?? []).map((c) => c.id),
      },
    };
  }

  // ---- Verdict, fix round ----

  private async verdict(
    input: ReleaseRunInput,
    release: ReleaseRow,
    cycleIds: string[],
    snapshot: ReleasePolicySnapshot,
    projectName: string,
    signal: AbortSignal,
    deadline: number,
    emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void,
  ): Promise<ReleaseOutcome> {
    const open = await this.prisma.defect.findMany({
      where: { releaseId: { in: cycleIds }, status: 'open', blocking: true },
      select: { id: true, source: true, category: true, path: true, title: true, remediable: true },
    });
    if (open.length === 0) {
      await this.setRelease(release.id, { status: 'verified', verdict: 'passed', phase: null });
      emit('release.verified', { releaseId: release.id, verdict: 'passed' });
      return this.approvalOrProduction(input, await this.loadRelease(release.id), projectName, signal, deadline, emit);
    }
    const agents = await eligibleFixAgents(this.prisma, input.organizationId);
    const remediable = open.filter((d) => d.remediable);
    const fixable = remediable.filter((d) => agents.has(fixRoleFor(d)));
    if (release.fixRound < snapshot.maxFixRounds && fixable.length > 0) {
      const round = release.fixRound + 1;
      emit('release.fix_round', { releaseId: release.id, fixRound: round, defectCount: fixable.length });
      return {
        kind: 'fix_round',
        apply: async (tx) => {
          const ids = await createFixTasks(tx, { organizationId: input.organizationId, projectId: input.projectId, releaseTaskId: input.taskId, round, tag: release.tag, defects: remediable, agents });
          await tx.release.updateMany({ where: { id: release.id, status: 'verifying' }, data: { fixRound: round, phase: 'fixing' } });
          if (ids.length === 0) throw new Error('A fix round created no task');
        },
      };
    }
    if (open.some((d) => d.source === 'smoke')) {
      await this.setRelease(release.id, { status: 'verification_failed', verdict: 'failed', phase: null, failureDetail: 'verification_failed' });
      throw new Fatal({ category: 'validation_error', message: 'The release failed its staging verification and no fix round is left.', retryable: false }, 'verification_failed');
    }
    await this.setRelease(release.id, { status: 'verified', verdict: 'risk', phase: null });
    emit('release.verified', { releaseId: release.id, verdict: 'risk' });
    return this.approvalOrProduction(input, await this.loadRelease(release.id), projectName, signal, deadline, emit);
  }

  // ---- Approval (REQ-65, REQ-66) ----

  private async approvalOrProduction(
    input: ReleaseRunInput,
    release: ReleaseRow,
    projectName: string,
    signal: AbortSignal,
    deadline: number,
    emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void,
  ): Promise<ReleaseOutcome> {
    const approvals = await this.prisma.approval.findMany({ where: { kind: 'production_release', subjectType: 'task', subjectId: input.taskId }, select: { status: true, payload: true } });
    const mine = approvals.filter((a) => (a.payload as { releaseId?: unknown } | null)?.releaseId === release.id);
    if (mine.some((a) => a.status === 'pending')) return { kind: 'done', message: 'The production decision is pending.' };
    if (!mine.some((a) => a.status === 'approved')) {
      const scope = await this.prisma.$transaction((tx) => releaseScope(tx, release.id), TX_OPTIONS);
      const needed = approvalNeeded(release.policy.productionApproval, { openBlocking: scope.openBlockingIds.length, otherRisk: scope.otherRiskCount });
      if (needed.needed) {
        const report = await prepareReleaseReport(this.prisma, this.store, release.id, 'verification');
        const payload = await this.prisma.$transaction(
          (tx) =>
            buildProductionPayload(tx, {
              releaseId: release.id,
              askedBecause: needed.askedBecause,
              scope,
              report,
              deployment: null,
              policy: { productionApproval: release.policy.productionApproval, approverRole: release.policy.approverRole, separationOfDuties: release.policy.separationOfDuties },
            }),
          TX_OPTIONS,
        );
        return {
          kind: 'approval',
          apply: async (tx) => {
            await insertReleaseReport(tx, report);
            await tx.approval.create({
              data: {
                organizationId: input.organizationId,
                kind: 'production_release',
                subjectType: 'task',
                subjectId: input.taskId,
                projectId: input.projectId,
                payload: payload as unknown as Prisma.InputJsonObject,
              },
            });
            await tx.release.updateMany({ where: { id: release.id, status: 'verified' }, data: { phase: 'awaiting_approval' } });
          },
        };
      }
    }
    return this.production(input, release, projectName, signal, deadline, emit);
  }

  // ---- Production (REQ-69) and finalization (REQ-70) ----

  private async production(
    input: ReleaseRunInput,
    release: ReleaseRow,
    projectName: string,
    signal: AbortSignal,
    deadline: number,
    emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void,
  ): Promise<ReleaseOutcome> {
    // Freeze and windows are read live (A-11); waiting refunds the attempt.
    const live = await readReleasePolicyOf(this.prisma, input.organizationId);
    const now = new Date();
    if (live.freeze.active) {
      await this.phase(release.id, 'waiting_for_window');
      return { kind: 'wait', delayMs: this.release.freezeRetryMs ?? 60 * 60_000, message: 'Production deploys are frozen.' };
    }
    if (!insideWindow(live.windows, now)) {
      await this.phase(release.id, 'waiting_for_window');
      return { kind: 'wait', delayMs: Math.max(1_000, nextWindowStart(live.windows, now).getTime() - now.getTime()), message: 'Production deploys wait for the next window.' };
    }
    const production = await this.prisma.$transaction((tx) => ensureEnvironmentRow(tx, { organizationId: input.organizationId, projectId: input.projectId, name: 'production' }), TX_OPTIONS);
    const before = await this.prisma.environment.findUniqueOrThrow({ where: { id: production.id }, select: { desiredState: true } });
    if (!(await this.prisma.$transaction((tx) => reserveEnvironmentSlot(tx, production.id, this.environmentLimits()), TX_OPTIONS))) {
      await this.phase(release.id, 'waiting_for_capacity');
      return { kind: 'wait', delayMs: this.release.capacityRetryMs ?? 5 * 60_000, message: 'Every environment slot is taken; production waits for one.' };
    }
    await this.phase(release.id, 'deploying_production');
    let result: OperationResult | null = null;
    try {
      result = await this.deploy(input, release, production.id, signal, deadline, emit, null, true);
    } finally {
      // CR-2: as staging's reservation, a slot this run newly reserved is given back unless the deploy succeeded (a
      // production that already served an earlier release keeps its slot; releaseEnvironmentSlot never frees a serving one).
      if (before.desiredState !== 'running' && result?.status !== 'succeeded') {
        await this.prisma
          .$transaction((tx) => releaseEnvironmentSlot(tx, production.id), TX_OPTIONS)
          .catch((error: unknown) => this.logger.warn({ organizationId: input.organizationId, runId: input.runId, traceId: input.traceId, environmentId: production.id, error: describeError(error) }, 'Could not release the production slot'));
      }
    }
    if (result.status !== 'succeeded') {
      await this.phase(release.id, null);
      const infrastructure = result.status === 'failed' && result.infrastructure;
      throw new Fatal(
        { category: 'tool_error', message: result.status === 'rolled_back' ? 'Production failed its check after the switch and was rolled back.' : `The production deploy failed: ${result.status === 'failed' ? result.message : ''}`, retryable: true },
        infrastructure ? (result.status === 'failed' && result.detail === 'release_image_missing' ? 'release_image_missing' : 'deploy_infrastructure') : 'production_deploy_failed',
      );
    }
    const repository = await this.prisma.repository.findUniqueOrThrow({ where: { projectId: input.projectId }, select: { name: true } });
    return this.finalize(input, release, projectName, repository.name, signal, deadline, emit);
  }

  private async finalize(
    input: ReleaseRunInput,
    release: ReleaseRow,
    _projectName: string,
    repositoryName: string,
    signal: AbortSignal,
    _deadline: number,
    emit: (type: RuntimeEvent['type'], payload: Record<string, unknown>) => void,
  ): Promise<ReleaseOutcome> {
    await this.phase(release.id, 'finalizing');
    const tag = finalTag(release.version);
    // A-25: required, idempotent steps; a provider failure keeps production serving and the next attempt resumes here.
    const provider = await this.providerOf(input.projectId);
    await provider.createTag({ name: repositoryName, tag, sha: release.commitSha, signal });
    if (provider.kind === 'github') {
      const body = renderReleaseBody({ version: release.version, entries: release.changelog.entries, totalCount: release.changelog.totalCount, omittedEarlierCommits: release.changelog.omittedEarlierCommits ?? 0 });
      await provider.publishRelease({ name: repositoryName, tag, title: tag, body, signal });
    }
    // REQ-130 (A-36): a released project keeps one environment slot: staging stops (its image is kept for start).
    await this.stopStaging(input, signal).catch((error: unknown) => this.logger.warn({ releaseId: release.id, error: describeError(error) }, 'Could not stop staging after the release'));
    emit('release.released', { releaseId: release.id, tag, version: release.version });
    return {
      kind: 'done',
      message: `Released ${tag}.`,
      apply: async (tx) => {
        await tx.release.updateMany({ where: { id: release.id, status: 'verified' }, data: { status: 'released', finalTag: tag, releasedAt: new Date(), phase: null } });
        await tx.release.updateMany({ where: { projectId: input.projectId, version: release.version, status: 'verified', id: { not: release.id } }, data: { status: 'superseded', phase: null } });
      },
    };
  }

  private async stopStaging(input: ReleaseRunInput, signal: AbortSignal): Promise<void> {
    const staging = await this.prisma.environment.findUnique({ where: { projectId_name: { projectId: input.projectId, name: 'staging' } }, select: { id: true, desiredState: true, name: true } });
    if (!staging || staging.desiredState !== 'running') return;
    const deployment = await this.prisma.$transaction(async (tx) => {
      const active = await tx.deployment.count({ where: { environmentId: staging.id, status: { in: ['queued', 'running'] } } });
      if (active > 0) return null;
      const row = await tx.deployment.create({ data: { organizationId: input.organizationId, projectId: input.projectId, environmentId: staging.id, action: 'stop', trigger: 'release_pipeline', status: 'queued' }, select: { id: true } });
      await tx.auditLog.create({
        data: { organizationId: input.organizationId, actorUserId: null, action: AUDIT_ACTIONS.DEPLOYMENT_REQUESTED, targetType: 'deployment', targetId: row.id, metadata: { projectId: input.projectId, action: 'stop', environment: 'staging', environmentId: staging.id, trigger: 'release_pipeline', status: 'queued' } },
      });
      return row;
    }, TX_OPTIONS);
    if (!deployment) return;
    let result: OperationResult;
    try {
      result = await this.release.operations.execute(deployment.id, { signal, runId: input.runId });
    } catch (error) {
      await this.abandonQueuedDeployment(deployment.id, signal.aborted);
      throw error;
    }
    if (result.status === 'busy') {
      // Leave it for the lane: a queued stop with its job.
      await this.prisma.job.create({
        data: { organizationId: input.organizationId, projectId: input.projectId, queue: this.release.deployQueue ?? DEPLOYMENTS_QUEUE, kind: 'deploy', payload: { deploymentId: deployment.id }, idempotencyKey: `deploy:${deployment.id}`, maxAttempts: 3 },
      });
    }
  }
}
