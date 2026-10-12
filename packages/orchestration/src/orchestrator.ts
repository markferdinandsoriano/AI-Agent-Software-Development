import {
  type AgentRunResult,
  type ArtifactSource,
  buildArtifactInputs,
  estimatePromptTokens,
  isTransportSet,
  MAX_MODEL_CALLS,
  type ModelTransport,
  type PostValidateContext,
  type PostValidateResult,
  runAgentTask,
  singleTransport,
  type TaskHandoff,
  totalTokens,
  type TransportSet,
  validateAgentOutput,
} from '@aico/agent-runtime';
import { type ArtifactStore, ArtifactStoreError, artifactStorageKey, uuidv7 } from '@aico/artifact-store';
import { agentValueLines, describeTemplate, PROTECTED_PATH_PATTERNS, type ProjectTemplateSummary, redactSecretsDeep, scanSecrets } from '@aico/git-provider';
import { scriptsOf } from './check-support.ts';
import type { Prisma, PrismaClient } from '@aico/database';
import { type Logger, newTraceId, runLogger } from '@aico/observability';
import {
  AGENT_OUTPUT_SCHEMAS,
  type AgentOutputSchemaId,
  type AgentRole,
  allowedReferenceIds,
  ARTIFACT_KINDS,
  type ArtifactKind,
  artifactKindForSchema,
  artifactStableIds,
  blockedReasonForRole,
  type CeoDelegationOutput,
  codeChangeArtifactSchema,
  type CodingRole,
  DEFAULT_QUALITY_POLICY,
  isCodingRole,
  type EngineeringLeadTechnicalPlanOutput,
  type QaTestPlanOutput,
  qaTestPlanOutputSchema,
  type QualityGatePayload,
  type QualityPolicy,
  qualityPolicySchema,
  type ReviewKind,
  type TestCase,
  type OutputAcceptanceContext,
  deferralRunAfter,
  isTerminalTaskStatus,
  MODEL_PROVIDER_LABELS,
  type ModelProvider,
  providerSupportsWorkspace,
  USAGE_DEFERRAL,
  ROLE_OUTPUT_SCHEMA_IDS,
  taskIdempotencyKey,
} from '@aico/shared';
import { backoffMs } from './backoff.ts';
import { type CodingOutcome, type EngineeringOptions, EngineeringPipeline } from './engineering.ts';
import { testCasesFor } from './quality/evidence.ts';
import { fixDefectsForTask } from './release/fix-rounds.ts';
import { ReleasePipeline, type ReleaseOptions, type ReleaseOutcome, type ReviewRound } from './release/pipeline.ts';
import { writePendingFinalReports } from './release/report.ts';
import { describeError } from './describe-error.ts';
import type { RuntimeEvent } from '@aico/agent-runtime';
import { type HeartbeatResult, HeartbeatPolicy } from './heartbeat.ts';
import { checkPostCall } from './budget.ts';
import { exhaustedProviders, type ProviderExhaustion } from './usage-windows.ts';
import {
  type ClaimedJob,
  claimJobs,
  expiredLeaseJobIds,
  finishJob,
  holdsLease,
  jobDeferrals,
  lockJob,
  lockProject,
  renewLease,
  requeueJob,
  resetJobDeferrals,
} from './queue.ts';
import {
  blockTask,
  createDelegatedTasks,
  createEngineeringTasks,
  deferralFields,
  resolveProject,
  runtimeEvents,
  settleCancellingProject,
  suspendAgent,
  transitionTask,
  writeEvents,
} from './workflow.ts';

export interface OrchestratorOptions {
  prisma: PrismaClient;
  /**
   * Phase 7 (REQ-16): the transport of each provider (`claude-cli` for anthropic, `codex-cli` for openai), chosen per
   * call from the calling agent's provider. A single transport (the fake, in tests) serves every provider.
   */
  transport: ModelTransport | TransportSet;
  /** Where planning outputs are written and input artifacts are read (ADR 0009). */
  artifactStore: ArtifactStore;
  logger: Logger;
  /** Job queue to poll; children are enqueued on the same queue. */
  queue: string;
  /** Identifies the lease holder in the Job row (diagnostics only; the lease token is what counts). */
  workerId: string;
  leaseMs?: number;
  heartbeatMs?: number;
  /**
   * S6-3: the run cap of organizations without `maxConcurrentRuns` (the worker passes ceil(WORKER_CONCURRENCY / 2)).
   * Absent (tests and embedders only; the worker always passes it): such organizations are capped only by the worker's concurrency.
   */
  defaultOrganizationRunCap?: number;
  /** Deadline for one run (both model calls). Default 300 s (A-6). */
  runTimeoutMs?: number;
  /**
   * Deadline for Product Manager and Engineering Lead runs, whose outputs are large (default 900 s): a real Eng Lead
   * call took 194 s on haiku.
   */
  planningRunTimeoutMs?: number;
  /** Whole-run deadline of a coding run (default 7200 s, Phase 5), including checks, reviews, remediation and merge. */
  codingRunTimeoutMs?: number;
  /**
   * Git provider, sandbox and workspaces for coding runs (Phase 4). Without it, a FRONTEND or BACKEND run fails at once
   * (`tool_error`, not retryable): the worker is not configured for engineering.
   */
  engineering?: EngineeringOptions;
  /**
   * Phase 6 releases (ADR 0016): the deployment runtime and the release image settings. Without it (or without
   * `engineering`), a release task's run fails at once (`tool_error`, not retryable): the worker is not configured for
   * releases.
   */
  release?: ReleaseOptions;
  /** Whole deadline of a release run (WORKER_RELEASE_RUN_TIMEOUT_SECONDS, default 3,600 s). */
  releaseRunTimeoutMs?: number;
  /**
   * The project template directory, described to Engineering Lead and coding runs (`inputs.projectTemplate`). Default:
   * the template next to @aico/git-provider's sources; a bundled worker passes it explicitly.
   */
  projectTemplateDir?: string;
}

export const DEFAULT_LEASE_MS = 120_000;
export const DEFAULT_HEARTBEAT_MS = 30_000;
export const DEFAULT_RUN_TIMEOUT_MS = 300_000;
export const DEFAULT_PLANNING_RUN_TIMEOUT_MS = 900_000;
export const DEFAULT_CODING_RUN_TIMEOUT_MS = 7_200_000;
export const DEFAULT_RELEASE_RUN_TIMEOUT_MS = 3_600_000;
/**
 * A job that is claimed although its project is paused (it came due anyway, e.g. enqueued just before the pause
 * committed) goes back in line this far ahead, its attempt refunded (REQ-4). Contrast PAUSED_JOB_DEFER_MS (1 h):
 * the park applied to every waiting job of a project when it is paused, undone by resume.
 */
export const PAUSED_CLAIM_RETRY_MS = 30_000;

const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;
const LEASE_EXPIRED_MESSAGE = 'The worker running this attempt stopped responding (lease expired); the task will be retried.';

/** An upstream artifact a run is given (refs only; content is loaded after the start transaction commits). */
export interface InputArtifactRef {
  artifactId: string;
  kind: ArtifactKind;
  version: number;
  title: string;
  schemaId: AgentOutputSchemaId;
  storageKey: string;
  sha256: string;
  sizeBytes: number;
}

/** What completion writes for an accepted planning output: the object is already in the store. */
interface StoredArtifact {
  artifactId: string;
  kind: ArtifactKind;
  schemaId: AgentOutputSchemaId;
  schemaVersion: number;
  storageKey: string;
  sha256: string;
  sizeBytes: number;
}

/** A run that passed eligibility, provider and usage-window checks and is ready for the model call. */
export interface StartedRun {
  kind: 'started';
  runId: string;
  traceId: string;
  organizationId: string;
  projectId: string;
  taskId: string;
  /** The run's attempt number (unique per task). */
  attempt: number;
  agentId: string;
  agentConfigVersionId: string;
  role: AgentRole;
  model: string;
  /** Phase 7: the provider of the run's configuration (its transport, REQ-16). */
  provider: ModelProvider;
  systemInstructions: string;
  maxTokensPerRun: number | null;
  handoff: TaskHandoff;
  /** Latest artifact of each succeeded dependency, in planning precedence order (REQ-9). */
  inputArtifacts: InputArtifactRef[];
  /** Phase 5 coding runs: the quality policy snapshot (REQ-9). */
  policy: QualityPolicy;
  /** Phase 5 coding runs: the reviewers chosen at preflight (REQ-32). */
  reviewers: Partial<Record<ReviewKind, { agentId: string }>>;
  /**
   * Phase 5: the run resumes an accepted quality gate (REQ-48): no model call. `finalAttempt`: no retry follows a
   * failure, so the pull request closes instead of waiting for one (CR-2).
   */
  resume: { pullRequestId: string; finalAttempt: boolean } | null;
  /** Phase 5 coding runs: the test plan artifact of the task's `qa-test-plan` dependency (REQ-12), loaded after commit. */
  testPlan: InputArtifactRef | null;
  /** The task's delegation key (test cases are filtered by it). */
  taskKey: string | null;
  /** Phase 6: a release task's run (the release pipeline; no model call of its own). */
  release?: boolean;
}

/** What `execute` hands to `completeRun` (CR-1): the runtime result plus what completion must re-check against. */
export interface ExecutedRun {
  result: AgentRunResult;
  /**
   * The ids this output may cite, from the loaded input artifacts (REQ-5); `{}` for roles that cite nothing. Completion
   * re-runs the acceptance checks with it (REQ-14): a PM or Eng Lead output without reference ids fails closed.
   */
  acceptanceContext: OutputAcceptanceContext;
  /**
   * Set when the assembled prompt alone was estimated over the agent's maxTokensPerRun (P1): the run ends
   * budget_exceeded (max_tokens_per_run) with no model call, and the agent is suspended like after an over-limit call.
   */
  preflightBudget: { estimatedTokens: number } | null;
  /** Coding runs: the pull request, the merge and the failure detail (Phase 4); Phase 5 decision, block, no change. */
  engineering?: CodingOutcome;
}

const TEST_PLAN_SCHEMA = 'qa.test_plan';

/** S5-4: a test plan that reproduces a secret value is a corrective-call issue (location and rule only, never the value). */
async function testPlanSecretCheck(output: unknown, ctx: PostValidateContext): Promise<PostValidateResult> {
  const hits = scanSecrets(agentValueLines(output));
  if (hits.length === 0 || ctx.lastCall) return { ok: true };
  ctx.emit('output.rejected', { callIndex: ctx.callIndex, schemaId: TEST_PLAN_SCHEMA, issues: hits.map((h) => `secrets: ${h.path}`) });
  return {
    ok: false,
    issues: hits
      .slice(0, 20)
      .map((h) => `secrets: ${h.path.replace(/^agent:/, '')} (line ${h.line} of that text) reproduces a secret value (rule ${h.ruleId}). Describe it by name or location; never repeat the value.`),
    failure: { category: 'validation_error', message: 'The test plan reproduced a secret value.', retryable: false },
  };
}
const CODING_SCHEMA = 'engineer.code_change';

/** A failed release run's detail, with its finer reason and permission only where the detail allows them (DB check). */
function releaseFailure(
  outcome: Extract<ReleaseOutcome, { kind: 'failed' }>,
): Pick<Prisma.AgentRunUpdateInput, 'failureDetail' | 'failureReason' | 'failurePermission' | 'failureStatusDetail'> {
  return {
    failureDetail: outcome.detail,
    failureReason: outcome.detail === 'provider_refused' ? (outcome.reason ?? null) : null,
    failurePermission: outcome.detail === 'github_permission_missing' ? (outcome.permission ?? null) : null,
    failureStatusDetail: outcome.detail === 'github_connection_invalid' ? (outcome.statusDetail ?? null) : null,
  };
}

/**
 * ADR 0020 (REQ-29): a coding or release task waits (requeued, attempt refunded) while its project's linked repository
 * is being checked or a target branch change is pending.
 */
export const REPOSITORY_UPDATING_DEFER_MS = 30_000;
/** F2: after this long in `provisioning`, a waiting run fails `provider_unavailable` instead of waiting again. */
export const REPOSITORY_UPDATING_MAX_MS = 15 * 60_000;

/** REQ-32 (C-19, A-10): what Eng Lead and coding agents are told about a linked repository instead of the template. */
const LINKED_REPOSITORY_NOTE = 'An existing repository linked by an admin. Read it before changing it.';

export type StartOutcome = StartedRun | { kind: 'finished' | 'skipped' | 'lost' | 'deferred' | 'cancelled' };
export type ProcessOutcome =
  | 'succeeded'
  /** Phase 5: the coding run ended waiting for an owner decision on its quality gate. */
  | 'needs_input'
  | 'retry'
  | 'failed'
  | 'blocked'
  | 'budget_exceeded'
  | 'requeued'
  | 'late'
  | 'skipped'
  | 'lost'
  | 'deferred'
  | 'cancelled';

/**
 * The only writer of task, run and job status (agent execution contract, invariant 1). Each step is one short
 * transaction; the model call happens between transactions, never inside one.
 */
export class Orchestrator {
  readonly queue: string;
  private readonly prisma: PrismaClient;
  private readonly transports: TransportSet;
  private readonly artifactStore: ArtifactStore;
  private readonly logger: Logger;
  private readonly options: OrchestratorOptions;
  private readonly leaseMs: number;
  private readonly heartbeatMs: number;
  private readonly runTimeoutMs: number;
  private readonly planningRunTimeoutMs: number;
  private readonly codingRunTimeoutMs: number;
  /** Null when the worker is not configured for coding runs. */
  readonly engineering: EngineeringPipeline | null;
  /** Null when the worker is not configured for releases (Phase 6). */
  readonly releases: ReleasePipeline | null;
  private readonly releaseRunTimeoutMs: number;
  private projectTemplateSummary: ProjectTemplateSummary | null | undefined;

  constructor(options: OrchestratorOptions) {
    this.options = options;
    this.prisma = options.prisma;
    this.transports = isTransportSet(options.transport) ? options.transport : singleTransport(options.transport);
    this.artifactStore = options.artifactStore;
    this.logger = options.logger;
    this.queue = options.queue;
    this.leaseMs = options.leaseMs ?? DEFAULT_LEASE_MS;
    this.heartbeatMs = options.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;
    this.runTimeoutMs = options.runTimeoutMs ?? DEFAULT_RUN_TIMEOUT_MS;
    this.planningRunTimeoutMs = options.planningRunTimeoutMs ?? DEFAULT_PLANNING_RUN_TIMEOUT_MS;
    this.codingRunTimeoutMs = options.codingRunTimeoutMs ?? DEFAULT_CODING_RUN_TIMEOUT_MS;
    this.engineering = options.engineering ? new EngineeringPipeline(options.prisma, options.artifactStore, options.logger, options.engineering) : null;
    this.releaseRunTimeoutMs = options.releaseRunTimeoutMs ?? DEFAULT_RELEASE_RUN_TIMEOUT_MS;
    this.releases =
      options.engineering && options.release
        ? new ReleasePipeline(options.prisma, options.artifactStore, options.logger, options.engineering, options.release)
        : null;
  }

  /** The template description (read once); null, with a warning, when the template cannot be read. */
  private projectTemplate(): ProjectTemplateSummary | null {
    if (this.projectTemplateSummary === undefined) {
      try {
        this.projectTemplateSummary = describeTemplate(this.options.projectTemplateDir);
      } catch (error) {
        this.logger.warn({ err: error instanceof Error ? error.message : String(error) }, 'Project template unreadable; runs get no template description');
        this.projectTemplateSummary = null;
      }
    }
    return this.projectTemplateSummary;
  }

  withWorkerId(workerId: string): Orchestrator {
    return new Orchestrator({ ...this.options, workerId });
  }

  claim(limit: number): Promise<ClaimedJob[]> {
    return claimJobs(this.prisma, {
      queue: this.queue,
      workerId: this.options.workerId,
      limit,
      leaseMs: this.leaseMs,
      ...(this.options.defaultOrganizationRunCap !== undefined ? { defaultOrganizationCap: this.options.defaultOrganizationRunCap } : {}),
    });
  }

  /** Renews the lease and reports whether the run should go on (`held`), lost its lease, or is being cancelled. */
  async heartbeat(job: ClaimedJob): Promise<HeartbeatResult> {
    const { held, projectStatus } = await renewLease(this.prisma, job, this.leaseMs);
    if (!held) return 'lost';
    return projectStatus === 'cancelling' || projectStatus === 'cancelled' ? 'cancelling' : 'held';
  }

  /** Claims and processes due jobs one at a time until none is due (tests and tooling). */
  async drain(maxJobs = 100): Promise<number> {
    let processed = 0;
    while (processed < maxJobs) {
      await this.reapExpiredLeases();
      const [job] = await this.claim(1);
      if (!job) break;
      await this.process(job);
      processed++;
    }
    return processed;
  }

  /**
   * Runs one claimed job end to end. `shutdown` aborting stops the model call and puts the task back in line; a
   * heartbeat that finds the project cancelling stops it for good (completeRun decides from the project status).
   */
  async process(job: ClaimedJob, shutdown?: AbortSignal): Promise<ProcessOutcome> {
    const started = await this.startRun(job);
    if (started.kind !== 'started') return started.kind === 'finished' ? 'blocked' : started.kind;
    if (started.release) return this.processRelease(job, started, shutdown);

    const controller = new AbortController();
    const onShutdown = () => controller.abort('shutdown');
    shutdown?.addEventListener('abort', onShutdown, { once: true });
    if (shutdown?.aborted) controller.abort('shutdown');
    const policy = new HeartbeatPolicy();
    const heartbeat = setInterval(() => {
      this.heartbeat(job)
        .catch(() => 'error' as const)
        .then((outcome) => {
          const reason = policy.record(outcome);
          if (reason && !controller.signal.aborted) {
            this.logger.warn({ jobId: job.id, outcome, reason }, 'Stopping run');
            controller.abort(reason);
          }
        });
    }, this.heartbeatMs);
    let executed: ExecutedRun;
    try {
      executed = await this.execute(started, controller.signal);
    } finally {
      clearInterval(heartbeat);
      shutdown?.removeEventListener('abort', onShutdown);
    }
    const outcome = await this.completeRun(job, started, executed);
    // REQ-46: after the decision commits, `aico/checks` says the pull request waits for the owner.
    if (outcome === 'needs_input' && executed.engineering?.decision) await this.engineering?.publishDecision(executed.engineering.decision);
    return outcome;
  }

  /**
   * Phase 6: a release task's run (the release pipeline) with the same heartbeat, cancel and shutdown handling as any
   * run; completion writes the task, run and job outcome (and the pipeline's atomic writes) in one transaction.
   */
  private async processRelease(job: ClaimedJob, started: StartedRun, shutdown?: AbortSignal): Promise<ProcessOutcome> {
    const controller = new AbortController();
    const onShutdown = () => controller.abort('shutdown');
    shutdown?.addEventListener('abort', onShutdown, { once: true });
    if (shutdown?.aborted) controller.abort('shutdown');
    const policy = new HeartbeatPolicy();
    const heartbeat = setInterval(() => {
      this.heartbeat(job)
        .catch(() => 'error' as const)
        .then((outcome) => {
          const reason = policy.record(outcome);
          if (reason && !controller.signal.aborted) {
            this.logger.warn({ jobId: job.id, outcome, reason }, 'Stopping release run');
            controller.abort(reason);
          }
        });
    }, this.heartbeatMs);
    let result: { outcome: ReleaseOutcome; events: RuntimeEvent[]; reviewRound: ReviewRound | null };
    try {
      result = this.releases
        ? await this.releases.run(
            { runId: started.runId, traceId: started.traceId, organizationId: started.organizationId, projectId: started.projectId, taskId: started.taskId, attempt: started.attempt, timeoutMs: this.releaseRunTimeoutMs },
            this.transports,
            controller.signal,
          )
        : {
            outcome: { kind: 'failed', failure: { category: 'tool_error', message: 'This worker is not configured for releases (deployment runtime).', retryable: false }, detail: null, status: 'failed', block: null },
            events: [],
            reviewRound: null,
          };
    } finally {
      clearInterval(heartbeat);
      shutdown?.removeEventListener('abort', onShutdown);
    }
    const outcome = await this.completeReleaseRun(job, started, result.outcome, result.events, controller.signal, result.reviewRound);
    // F5: a release that ended without a successful deploy keeps no image beyond the retention (current, previous, newest).
    if (result.outcome.kind === 'failed' && this.options.release) {
      await this.options.release.operations.retain(started.projectId).catch((error: unknown) => this.logger.warn({ projectId: started.projectId, error: describeError(error) }, 'Image retention failed'));
    }
    // REQ-93: final reports of releases that ended (here, in the API or by a cancel) are written by the worker.
    await writePendingFinalReports(this.prisma, this.artifactStore, { logger: this.logger }).catch(() => 0);
    return outcome;
  }

  /** The release run's completion (REQ-22, REQ-61, REQ-66): one transaction, like recordCompletion. */
  private async completeReleaseRun(
    job: ClaimedJob,
    started: StartedRun,
    outcome: ReleaseOutcome,
    events: RuntimeEvent[],
    signal: AbortSignal,
    reviewRound: ReviewRound | null = null,
  ): Promise<ProcessOutcome> {
    const log = runLogger(this.logger, { organizationId: started.organizationId, runId: started.runId, traceId: started.traceId });
    const result = await this.prisma.$transaction(async (tx): Promise<ProcessOutcome> => {
      const locked = await lockJob(tx, job.id);
      const held = holdsLease(locked, job);
      await lockProject(tx, started.projectId);
      const eventCtx = { organizationId: started.organizationId, runId: started.runId, traceId: started.traceId };
      await writeEvents(tx, eventCtx, runtimeEvents(events));
      const task = await tx.task.findUniqueOrThrow({ where: { id: started.taskId } });
      const run = await tx.agentRun.findUniqueOrThrow({ where: { id: started.runId } });
      const finishRun = (data: Prisma.AgentRunUpdateInput) => tx.agentRun.update({ where: { id: started.runId }, data: { finishedAt: new Date(), ...data } });
      const finished = (payload: Record<string, unknown>) => writeEvents(tx, eventCtx, [{ type: 'run.finished', payload }]);
      const resolve = () => resolveProject(tx, { projectId: started.projectId, queue: this.queue });
      if (!held || isTerminalTaskStatus(task.status) || run.status !== 'running') {
        if (run.status === 'running') await finishRun({ status: 'cancelled', failureMessage: 'The worker lost its lease; this result was not used.', retryable: false });
        if (held && locked) await finishJob(tx, job.id, 'done');
        await finished({ status: 'cancelled', accepted: false, late: true });
        return 'late';
      }
      const project = await tx.project.findUniqueOrThrow({ where: { id: started.projectId }, select: { status: true } });
      if (project.status === 'cancelling' || project.status === 'cancelled') {
        await finishRun({ status: 'cancelled', failureCategory: 'cancelled_by_owner', failureMessage: 'The project was cancelled; the release run was stopped.', retryable: false });
        await transitionTask(tx, task.id, 'running', 'cancelled');
        // REQ-96: the task's unfinished releases end cancelled and their open defects become obsolete.
        const open = await tx.release.findMany({ where: { taskId: task.id, status: { in: ['building', 'verifying', 'verified'] } }, select: { id: true } });
        await tx.release.updateMany({ where: { id: { in: open.map((r) => r.id) } }, data: { status: 'cancelled', phase: null } });
        await tx.defect.updateMany({ where: { releaseId: { in: open.map((r) => r.id) }, status: 'open' }, data: { status: 'obsolete', resolvedAt: new Date() } });
        await finishJob(tx, job.id, 'done');
        await finished({ status: 'cancelled', accepted: false, cancelledByOwner: true });
        await resolve();
        return 'cancelled';
      }
      // REQ-50, round-based on the release path: a round with a reviewer's rate-limit signal counts below (whatever the
      // other reviewer completed); a round without one resets the count when it finished (the reviews passed, failed or
      // moved on) or when at least one reviewer completed a call (a wait for preflight exhaustion alone keeps it).
      const signalRound = outcome.kind === 'wait' && outcome.deferral?.signal === true;
      if (!signalRound && reviewRound && !reviewRound.signal && (!reviewRound.deferred || reviewRound.completedCall)) await resetJobDeferrals(tx, job.id);
      switch (outcome.kind) {
        case 'done':
          await outcome.apply?.(tx);
          await finishRun({ status: 'succeeded' });
          await transitionTask(tx, task.id, 'running', 'succeeded');
          await finishJob(tx, job.id, 'done');
          await finished({ status: 'succeeded', accepted: true });
          await resolve();
          return 'succeeded';
        case 'wait': {
          // CR-2 (REQ-50): a reviewer's rate-limit deferral counts like a deferred coding run; after
          // USAGE_DEFERRAL.maxConsecutiveDeferrals with no completed call, the next one fails retryable so a misclassified
          // signal cannot requeue the release forever.
          // QA-1: a preflight exhaustion (no call) neither counts nor fails.
          if (outcome.deferral?.signal) {
            const prior = await jobDeferrals(tx, job.id);
            if (prior >= USAGE_DEFERRAL.maxConsecutiveDeferrals) {
              const message = `${MODEL_PROVIDER_LABELS[outcome.deferral.provider]} kept reporting its usage limit as reached; the release run failed so it cannot wait forever.`;
              const retry = locked !== null && locked.attempts < locked.maxAttempts;
              // The release no longer waits for the window (the trigger clears waitingProvider with the phase).
              await tx.release.updateMany({ where: { taskId: task.id, phase: 'waiting_for_usage_window' }, data: { phase: 'reviewing' } });
              await finishRun({ status: 'failed', failureCategory: 'model_error', failureMessage: message, retryable: true });
              await finished({ status: 'failed', failureCategory: 'model_error', accepted: false, retry, deferrals: prior });
              if (retry) {
                await transitionTask(tx, task.id, 'running', 'queued');
                await requeueJob(tx, job.id, { delayMs: backoffMs(locked.attempts), lastError: message, deferrals: 'reset' });
                return 'retry';
              }
              await transitionTask(tx, task.id, 'running', 'failed');
              await finishJob(tx, job.id, 'dead', message);
              await resolve();
              return 'failed';
            }
          }
          // A step: the run ends, the task waits in line (window, freeze, capacity or usage window), the attempt is
          // refunded (REQ-27, REQ-74, REQ-47).
          await finishRun({ status: 'succeeded', failureMessage: outcome.message.slice(0, 500) });
          await transitionTask(tx, task.id, 'running', 'queued');
          await requeueJob(tx, job.id, { delayMs: outcome.delayMs, refundAttempt: true, lastError: outcome.message, ...(outcome.deferral?.signal ? { deferrals: 'increment' as const } : {}) });
          await finished({ status: 'succeeded', accepted: true, outcome: 'waiting' });
          return 'requeued';
        }
        case 'fix_round':
          await outcome.apply(tx);
          await finishRun({ status: 'succeeded' });
          await transitionTask(tx, task.id, 'running', 'pending');
          await finishJob(tx, job.id, 'done');
          await finished({ status: 'succeeded', accepted: true, outcome: 'fix_round' });
          await resolve();
          return 'succeeded';
        case 'approval':
          await outcome.apply(tx);
          await finishRun({ status: 'needs_input' });
          await transitionTask(tx, task.id, 'running', 'awaiting_approval');
          await finishJob(tx, job.id, 'done');
          await finished({ status: 'needs_input', accepted: false });
          await resolve();
          return 'needs_input';
        case 'failed': {
          const { failure } = outcome;
          if (outcome.status === 'cancelled' && !(signal.aborted && signal.reason === 'owner_cancel')) {
            await finishRun({ status: 'cancelled', failureMessage: 'The worker stopped during the release run; the task will be retried.', retryable: true });
            await transitionTask(tx, task.id, 'running', 'queued');
            await requeueJob(tx, job.id, { delayMs: 0, refundAttempt: true, lastError: 'Worker stopped during the run' });
            await finished({ status: 'cancelled', accepted: false });
            return 'requeued';
          }
          if (outcome.block) {
            await finishRun({ status: 'failed', failureCategory: failure.category, failureMessage: failure.message, retryable: false, ...releaseFailure(outcome) });
            await blockTask(tx, task.id, 'running', outcome.block);
            await finishJob(tx, job.id, 'done');
            await finished({ status: 'failed', failureCategory: failure.category, accepted: false, retry: false });
            await resolve();
            return 'blocked';
          }
          const retry = failure.retryable && locked !== null && locked.attempts < locked.maxAttempts;
          await finishRun({ status: outcome.status === 'timed_out' ? 'timed_out' : 'failed', failureCategory: failure.category, failureMessage: failure.message, retryable: failure.retryable, ...releaseFailure(outcome) });
          await finished({ status: outcome.status, failureCategory: failure.category, accepted: false, retry });
          if (retry) {
            await transitionTask(tx, task.id, 'running', 'queued');
            await requeueJob(tx, job.id, { delayMs: backoffMs(locked.attempts), lastError: failure.message });
            return 'retry';
          }
          await transitionTask(tx, task.id, 'running', 'failed');
          await finishJob(tx, job.id, 'dead', failure.message);
          await resolve();
          return 'failed';
        }
      }
    }, TX_OPTIONS);
    log.info({ outcome: result, kind: outcome.kind }, 'Release run finished');
    return result;
  }

  /**
   * The run deadline (A-2: by output schema): a coding output gets the coding deadline (model calls, checks, reviews,
   * remediation and merge); PM, Eng Lead, UI/UX and the QA test plan the longer planning deadline; others the default.
   */
  runTimeoutMsFor(role: AgentRole, schemaId?: AgentOutputSchemaId | null): number {
    if (schemaId === CODING_SCHEMA || (schemaId === undefined && isCodingRole(role))) return this.codingRunTimeoutMs;
    if (schemaId === TEST_PLAN_SCHEMA) return this.planningRunTimeoutMs;
    return role === 'PRODUCT_MANAGER' || role === 'ENGINEERING_LEAD' || role === 'UI_UX' ? this.planningRunTimeoutMs : this.runTimeoutMs;
  }

  /**
   * Loads the input artifacts through the store (sha256 verified), then makes the model call(s); all outside any
   * transaction. An input that is missing, tampered or unreadable fails the run `storage_error` (not retryable)
   * before any model call (REQ-13).
   */
  async execute(started: StartedRun, signal: AbortSignal = new AbortController().signal): Promise<ExecutedRun> {
    const loaded = await this.loadInputs(started);
    if (!loaded.ok) return { result: loaded.result, acceptanceContext: {}, preflightBudget: null };
    const acceptanceContext: OutputAcceptanceContext = { ...loaded.acceptanceContext, role: started.role };
    const schemaId = started.handoff.expectedOutput.schemaId;
    if (started.maxTokensPerRun !== null && !started.resume) {
      const estimatedTokens = estimatePromptTokens({ role: started.role, systemInstructions: started.systemInstructions, handoff: loaded.handoff });
      if (estimatedTokens > started.maxTokensPerRun) {
        return {
          result: {
            status: 'failed',
            failure: { category: 'policy_violation', message: 'The prompt is larger than the agent allows per run.', retryable: false },
            calls: [],
            events: [],
            costUnknown: false,
          },
          acceptanceContext,
          preflightBudget: { estimatedTokens },
        };
      }
    }
    if (schemaId === CODING_SCHEMA && isCodingRole(started.role)) {
      if (!this.engineering) {
        return {
          result: {
            status: 'failed',
            failure: { category: 'tool_error', message: 'This worker is not configured for engineering runs (git provider and sandbox).', retryable: false },
            calls: [],
            events: [],
            costUnknown: false,
          },
          acceptanceContext,
          preflightBudget: null,
        };
      }
      const { result, outcome } = await this.engineering.run(
        {
          runId: started.runId,
          traceId: started.traceId,
          organizationId: started.organizationId,
          projectId: started.projectId,
          taskId: started.taskId,
          attempt: started.attempt,
          role: started.role as CodingRole,
          model: started.model,
          provider: started.provider,
          systemInstructions: started.systemInstructions,
          handoff: loaded.handoff,
          acceptanceContext,
          timeoutMs: this.runTimeoutMsFor(started.role, schemaId),
          agentId: started.agentId,
          agentConfigVersionId: started.agentConfigVersionId,
          policy: started.policy,
          reviewers: started.reviewers,
          resume: started.resume,
          testCases: loaded.testCases,
          testCasesTruncated: loaded.testCasesTruncated,
        },
        this.transports,
        signal,
      );
      return { result, acceptanceContext, preflightBudget: null, engineering: outcome };
    }
    const testPlan = schemaId === TEST_PLAN_SCHEMA;
    const result = await runAgentTask({
      handoff: loaded.handoff,
      acceptanceContext,
      role: started.role,
      systemInstructions: started.systemInstructions,
      model: started.model,
      provider: started.provider,
      transport: this.transports.forProvider(started.provider),
      timeoutMs: this.runTimeoutMsFor(started.role, schemaId),
      signal,
      // S5-4: the QA test plan is given to coding runs and reviewers: a secret value in it gets the corrective call.
      ...(testPlan ? { postValidate: testPlanSecretCheck } : {}),
    });
    if (!testPlan) return { result, acceptanceContext, preflightBudget: null };
    // After the corrective call, a value still there is masked before the artifact and the events are stored.
    const output = result.output === undefined ? null : redactSecretsDeep(result.output);
    const events = redactSecretsDeep(result.events);
    return { result: { ...result, ...(output ? { output: output.value } : {}), events: events.value }, acceptanceContext, preflightBudget: null };
  }

  private async loadInputs(
    started: StartedRun,
  ): Promise<
    | { ok: true; handoff: TaskHandoff; acceptanceContext: OutputAcceptanceContext; testCases: TestCase[]; testCasesTruncated: boolean }
    | { ok: false; result: AgentRunResult }
  > {
    const schemaId = started.handoff.expectedOutput.schemaId;
    const testPlan = schemaId === TEST_PLAN_SCHEMA;
    const citesInputs = started.role === 'PRODUCT_MANAGER' || started.role === 'ENGINEERING_LEAD' || started.role === 'UI_UX' || testPlan;
    // Coding runs get no context here: their tests rule (with acceptance criteria, name a test unless the change is
    // documentation only) needs the real diff, so the engineering pipeline applies it after collecting the change (R-3).
    const storageFailure = (ref: { artifactId: string }, error: unknown) => {
      const code = error instanceof ArtifactStoreError ? error.code : 'parse';
      runLogger(this.logger, { organizationId: started.organizationId, runId: started.runId, traceId: started.traceId }).error(
        { artifactId: ref.artifactId, taskId: started.taskId, code },
        'Input artifact unavailable; the run fails without a model call',
      );
      return {
        ok: false as const,
        result: {
          status: 'failed' as const,
          failure: { category: 'storage_error' as const, message: 'An input document is missing or failed its integrity check; no model call was made.', retryable: false },
          calls: [],
          events: [],
          costUnknown: false,
        },
      };
    };
    // REQ-12: a coding run gets only the test cases of its task key (never the whole plan, S-6).
    let testCases: TestCase[] = [];
    let testCasesTruncated = false;
    let handoff = started.handoff;
    if (started.testPlan) {
      try {
        const bytes = await this.artifactStore.get(started.testPlan.storageKey, started.testPlan.sha256, { expectedSize: started.testPlan.sizeBytes });
        const plan = qaTestPlanOutputSchema.parse(JSON.parse(bytes.toString('utf8'))) as QaTestPlanOutput;
        ({ testCases, truncated: testCasesTruncated } = testCasesFor(plan.testCases, started.taskKey));
        handoff = { ...handoff, requiredInputs: { ...handoff.requiredInputs, testCases, testCasesTruncated } };
      } catch (error) {
        return storageFailure(started.testPlan, error);
      }
    }
    if (started.inputArtifacts.length === 0) {
      return { ok: true, handoff, acceptanceContext: citesInputs ? { referenceIds: [], ...(testPlan ? { taskKeys: [] } : {}) } : {}, testCases, testCasesTruncated };
    }
    const loaded: ArtifactSource[] = [];
    const parsedContent = new Map<string, unknown>();
    for (const ref of started.inputArtifacts) {
      try {
        const bytes = await this.artifactStore.get(ref.storageKey, ref.sha256, { expectedSize: ref.sizeBytes });
        const text = bytes.toString('utf8');
        const content: unknown = JSON.parse(text);
        parsedContent.set(ref.artifactId, content);
        loaded.push({
          artifactId: ref.artifactId,
          kind: ref.kind,
          version: ref.version,
          title: ref.title,
          sha256: ref.sha256,
          ids: artifactStableIds(ref.schemaId, content),
          text,
        });
      } catch (error) {
        return storageFailure(ref, error);
      }
    }
    const artifacts = buildArtifactInputs(loaded);
    // The test plan cites requirement and story ids, and the keys of the input technical plan's tasks (REQ-11).
    const taskKeys = testPlan
      ? started.inputArtifacts
          .filter((ref) => ref.kind === 'technical_plan')
          .flatMap((ref) => ((parsedContent.get(ref.artifactId) as EngineeringLeadTechnicalPlanOutput | undefined)?.engineeringTasks ?? []).map((t) => t.key))
      : undefined;
    return {
      ok: true,
      handoff: { ...handoff, requiredInputs: { ...handoff.requiredInputs, artifacts } },
      acceptanceContext: citesInputs ? { referenceIds: allowedReferenceIds(started.role, loaded), ...(taskKeys ? { taskKeys } : {}) } : {},
      testCases,
      testCasesTruncated,
    };
  }

  /** Eligibility and pre-call budget checks, then the run row (running) — or a terminal outcome without a call. */
  async startRun(job: ClaimedJob): Promise<StartOutcome> {
    return this.prisma.$transaction(async (tx) => {
      if (!holdsLease(await lockJob(tx, job.id), job)) return { kind: 'lost' as const };
      const ref = await tx.task.findFirst({ where: { id: job.taskId, organizationId: job.organizationId }, select: { projectId: true } });
      if (!ref) {
        await finishJob(tx, job.id, 'dead', 'Task not found');
        return { kind: 'skipped' as const };
      }
      await lockProject(tx, ref.projectId);
      const task = await tx.task.findUniqueOrThrow({
        where: { id: job.taskId },
        include: { project: true, assignee: { include: { currentConfigVersion: true } } },
      });
      if (isTerminalTaskStatus(task.status)) {
        await finishJob(tx, job.id, 'done');
        return { kind: 'skipped' as const };
      }
      if (task.status !== 'queued') {
        await finishJob(tx, job.id, 'dead', `Task was ${task.status} when its job ran`);
        return { kind: 'skipped' as const };
      }
      // Owner controls (REQ-4, REQ-5): a paused project starts nothing (the claim is undone and retried later);
      // a cancelled one cancels the task.
      if (task.project.status === 'paused') {
        await requeueJob(tx, job.id, { delayMs: PAUSED_CLAIM_RETRY_MS, refundAttempt: true });
        return { kind: 'deferred' as const };
      }
      if (task.project.status === 'cancelling' || task.project.status === 'cancelled') {
        await transitionTask(tx, task.id, 'queued', 'cancelled');
        await finishJob(tx, job.id, 'done');
        await settleCancellingProject(tx, task.projectId);
        return { kind: 'cancelled' as const };
      }

      const resolve = () => resolveProject(tx, { projectId: task.projectId, queue: this.queue });
      // ADR 0020: a linked repository is never provisioned from the template (C-8) and has no releases (C-20).
      const needsRepository = task.kind === 'release' || (task.outputSchemaId === CODING_SCHEMA && isCodingRole(task.assigneeRole));
      if (needsRepository) {
        const repository = await tx.repository.findUnique({ where: { projectId: task.projectId }, select: { id: true, origin: true, status: true, pendingTargetBranch: true, updatedAt: true } });
        if (repository?.origin === 'linked' && task.kind === 'release') {
          await blockTask(tx, task.id, 'queued', 'release_needs_template_repository');
          await finishJob(tx, job.id, 'done');
          await resolve();
          return { kind: 'finished' as const };
        }
        if (repository && repository.status === 'provisioning' && (repository.origin === 'linked' || repository.pendingTargetBranch !== null)) {
          const ageMs = Date.now() - repository.updatedAt.getTime();
          // F2: a check or switch that never finishes (no repository lane running, a lost job) does not hold runs forever.
          if (ageMs >= REPOSITORY_UPDATING_MAX_MS) {
            this.logger.warn({ organizationId: task.organizationId, repositoryId: repository.id, provisioningAgeMs: ageMs, taskId: task.id }, 'Repository still updating after the limit; the run fails');
            const agent = task.assignee;
            const config = agent?.currentConfigVersion ?? null;
            const attempt = task.attempts + 1;
            if (agent && config) {
              const traceId = newTraceId();
              const now = new Date();
              const run = await tx.agentRun.create({
                data: {
                  organizationId: task.organizationId,
                  projectId: task.projectId,
                  taskId: task.id,
                  agentId: agent.id,
                  agentConfigVersionId: config.id,
                  attempt,
                  idempotencyKey: taskIdempotencyKey(task.id),
                  traceId,
                  model: config.model,
                  transport: this.transports.forProvider(config.provider).name,
                  status: 'failed',
                  startedAt: now,
                  finishedAt: now,
                  failureCategory: 'tool_error',
                  failureDetail: 'provider_unavailable',
                  failureMessage: 'The repository was still being checked or switched after 15 minutes; no work was started.',
                  retryable: false,
                },
              });
              await writeEvents(tx, { organizationId: task.organizationId, runId: run.id, traceId }, [
                { type: 'run.finished', payload: { status: 'failed', failureCategory: 'tool_error', accepted: false } },
              ]);
            }
            await transitionTask(tx, task.id, 'queued', 'failed', { attempts: attempt });
            await finishJob(tx, job.id, 'dead', 'The repository was still updating after 15 minutes');
            await resolve();
            return { kind: 'finished' as const };
          }
          this.logger.warn({ organizationId: task.organizationId, repositoryId: repository.id, provisioningAgeMs: ageMs, taskId: task.id }, 'Run deferred: the repository is being checked or switched');
          await requeueJob(tx, job.id, { delayMs: REPOSITORY_UPDATING_DEFER_MS, refundAttempt: true, lastError: 'The repository is being checked or switched' });
          return { kind: 'deferred' as const };
        }
      }
      const agent = task.assignee;
      const config = agent?.currentConfigVersion ?? null;
      // Phase 6 (REQ-22, A-2): a release task is dispatched by kind, before the schema, agent usability and budget
      // checks: its run makes no model call; it is attributed to the assigned Engineering Lead whatever its state.
      if (task.kind === 'release') {
        if (!agent || !config) {
          await blockTask(tx, task.id, 'queued', 'agent_unavailable');
          await finishJob(tx, job.id, 'done');
          await resolve();
          return { kind: 'finished' as const };
        }
        const traceId = newTraceId();
        const attempt = task.attempts + 1;
        const now = new Date();
        const run = await tx.agentRun.create({
          data: {
            organizationId: task.organizationId,
            projectId: task.projectId,
            taskId: task.id,
            agentId: agent.id,
            agentConfigVersionId: config.id,
            attempt,
            idempotencyKey: taskIdempotencyKey(task.id),
            traceId,
            model: config.model,
            transport: this.transports.forProvider(config.provider).name,
            provider: config.provider,
            status: 'running',
            startedAt: now,
            runTimeoutSeconds: Math.round(this.releaseRunTimeoutMs / 1000),
          },
        });
        await transitionTask(tx, task.id, 'queued', 'running', { attempts: attempt });
        await writeEvents(tx, { organizationId: task.organizationId, runId: run.id, traceId }, [
          { type: 'run.started', payload: { attempt, jobAttempt: job.attempts, agentConfigVersionId: config.id, model: config.model, provider: config.provider, transport: this.transports.forProvider(config.provider).name } },
        ]);
        return {
          kind: 'started' as const,
          release: true,
          runId: run.id,
          traceId,
          organizationId: task.organizationId,
          projectId: task.projectId,
          taskId: task.id,
          attempt,
          agentId: agent.id,
          agentConfigVersionId: config.id,
          role: task.assigneeRole,
          model: config.model,
          provider: config.provider,
          systemInstructions: '',
          maxTokensPerRun: null,
          handoff: {
            handoffId: run.id,
            organizationId: task.organizationId,
            projectId: task.projectId,
            taskId: task.id,
            fromAgentId: null,
            toAgentId: agent.id,
            agentConfigVersionId: config.id,
            objective: task.objective,
            context: { summary: '', artifactRefs: [] },
            requiredInputs: {},
            expectedOutput: { schemaId: 'engineer.code_change', schemaVersion: 1 },
            acceptanceCriteria: task.acceptanceCriteria,
            limits: { maxIterations: 0, timeoutSeconds: Math.round(this.releaseRunTimeoutMs / 1000), maxTokens: null },
            idempotencyKey: taskIdempotencyKey(task.id),
          },
          inputArtifacts: [],
          policy: DEFAULT_QUALITY_POLICY,
          reviewers: {},
          resume: null,
          testPlan: null,
          taskKey: task.delegationKey,
        };
      }
      const schemaId = task.outputSchemaId as AgentOutputSchemaId | null;
      if (!agent || !config || !schemaId || !(task.assigneeRole in ROLE_OUTPUT_SCHEMA_IDS)) {
        const laterPhase = task.assigneeRole in ROLE_OUTPUT_SCHEMA_IDS ? null : blockedReasonForRole(task.assigneeRole);
        await blockTask(tx, task.id, 'queued', laterPhase ?? 'agent_unavailable');
        await finishJob(tx, job.id, 'done');
        await resolve();
        return { kind: 'finished' as const };
      }

      const traceId = newTraceId();
      const attempt = task.attempts + 1;
      const runBase = {
        organizationId: task.organizationId,
        projectId: task.projectId,
        taskId: task.id,
        agentId: agent.id,
        agentConfigVersionId: config.id,
        attempt,
        idempotencyKey: taskIdempotencyKey(task.id),
        traceId,
        model: config.model,
        transport: this.transports.forProvider(config.provider).name,
        provider: config.provider,
      };
      const now = new Date();

      const usable = agent.enabled && agent.archivedAt === null && agent.suspendedAt === null && agent.organizationId === task.organizationId;
      if (!usable) {
        const run = await tx.agentRun.create({
          data: {
            ...runBase,
            status: 'failed',
            startedAt: now,
            finishedAt: now,
            failureCategory: 'policy_violation',
            failureMessage: 'The assigned agent is archived, disabled or suspended.',
            retryable: false,
          },
        });
        await writeEvents(tx, { organizationId: task.organizationId, runId: run.id, traceId }, [
          { type: 'run.finished', payload: { status: 'failed', failureCategory: 'policy_violation', accepted: false } },
        ]);
        await blockTask(tx, task.id, 'queued', 'agent_unavailable', { attempts: attempt });
        await finishJob(tx, job.id, 'done');
        await resolve();
        return { kind: 'finished' as const };
      }

      // Phase 7 (A-1): a coding run on a provider that cannot be given a workspace (Codex) fails at once, not retryable,
      // with no model call; retrying won't help until the agent moves to another provider.
      const coding = schemaId === CODING_SCHEMA && isCodingRole(task.assigneeRole);
      if (coding && !providerSupportsWorkspace(config.provider, 'edit')) {
        const message = 'Codex agents can’t read or change code yet on this computer, so no model call was made. Move the agent to a Claude model with a new version, then retry the task.';
        const run = await tx.agentRun.create({
          data: { ...runBase, status: 'failed', startedAt: now, finishedAt: now, failureCategory: 'policy_violation', failureDetail: 'provider_unsupported_for_purpose', failureMessage: message, retryable: false },
        });
        await writeEvents(tx, { organizationId: task.organizationId, runId: run.id, traceId }, [
          { type: 'run.finished', payload: { status: 'failed', failureCategory: 'policy_violation', failureDetail: 'provider_unsupported_for_purpose', accepted: false } },
        ]);
        await transitionTask(tx, task.id, 'queued', 'failed', { attempts: attempt });
        await finishJob(tx, job.id, 'dead', message);
        await resolve();
        return { kind: 'finished' as const };
      }

      // Phase 7 (REQ-43): the claim skipped exhausted providers, but the window may have run out since: put the job back
      // until the reset (plus jitter), attempt refunded, no run row.
      const exhausted = await exhaustedProviders(tx);
      const assigneeExhaustion = exhausted.get(config.provider);
      if (assigneeExhaustion) {
        await requeueJob(tx, job.id, { delayMs: 0, runAfter: deferralRunAfter(assigneeExhaustion.resetsAt, now), refundAttempt: true });
        return { kind: 'deferred' as const };
      }

      const organization = await tx.organization.findUniqueOrThrow({ where: { id: task.organizationId }, select: { qualityPolicy: true } });

      // ---- Phase 5 coding runs: the policy snapshot, a resumable quality gate, and the reviewer preflight. ----
      let policy: QualityPolicy = qualityPolicySchema.safeParse(organization.qualityPolicy).data ?? DEFAULT_QUALITY_POLICY;
      let resume: StartedRun['resume'] = null;
      let reviewers: StartedRun['reviewers'] = {};
      if (coding) {
        const resumable = await this.resumableQualityGate(tx, task.id);
        if (resumable) {
          // REQ-48, A-9: no reviewer preflight; the pull request's own snapshot governs its merge.
          resume = { pullRequestId: resumable.pullRequestId, finalAttempt: job.attempts >= job.maxAttempts };
          policy = resumable.policy ?? policy;
        } else {
          const picked = await this.pickReviewers(tx, { organizationId: task.organizationId, assigneeAgentId: agent.id, policy, exhausted });
          if (picked.kind === 'exhausted') {
            // REQ-44: every eligible reviewer of a required review is on an exhausted provider: wait for the earliest reset.
            await requeueJob(tx, job.id, { delayMs: 0, runAfter: deferralRunAfter(picked.until, now), refundAttempt: true });
            return { kind: 'deferred' as const };
          }
          if (picked.kind === 'unsupported') {
            const message = 'Codex agents can’t review code yet on this computer, so no model call was made. Move the reviewer to a Claude model with a new version, then retry the task.';
            const run = await tx.agentRun.create({
              data: { ...runBase, status: 'failed', startedAt: now, finishedAt: now, failureCategory: 'policy_violation', failureDetail: 'provider_unsupported_for_purpose', failureMessage: message, retryable: false },
            });
            await writeEvents(tx, { organizationId: task.organizationId, runId: run.id, traceId }, [
              { type: 'run.finished', payload: { status: 'failed', failureCategory: 'policy_violation', failureDetail: 'provider_unsupported_for_purpose', accepted: false } },
            ]);
            await transitionTask(tx, task.id, 'queued', 'failed', { attempts: attempt });
            await finishJob(tx, job.id, 'dead', message);
            await resolve();
            return { kind: 'finished' as const };
          }
          if (picked.kind === 'missing') {
            const run = await tx.agentRun.create({
              data: {
                ...runBase,
                status: 'failed',
                startedAt: now,
                finishedAt: now,
                failureCategory: 'policy_violation',
                failureDetail: 'review_unavailable',
                failureMessage: 'A required reviewer (an enabled SECURITY or QA agent) is not available; no model call was made.',
                retryable: false,
              },
            });
            await writeEvents(tx, { organizationId: task.organizationId, runId: run.id, traceId }, [
              { type: 'run.finished', payload: { status: 'failed', failureCategory: 'policy_violation', accepted: false } },
            ]);
            await blockTask(tx, task.id, 'queued', 'agent_unavailable', { attempts: attempt });
            await finishJob(tx, job.id, 'done');
            await resolve();
            return { kind: 'finished' as const };
          }
          reviewers = picked.reviewers;
        }
      }

      const run = await tx.agentRun.create({
        data: { ...runBase, status: 'running', startedAt: now, runTimeoutSeconds: Math.round(this.runTimeoutMsFor(task.assigneeRole, schemaId) / 1000) },
      });
      await transitionTask(tx, task.id, 'queued', 'running', { attempts: attempt });
      await writeEvents(tx, { organizationId: task.organizationId, runId: run.id, traceId }, [
        {
          type: 'run.started',
          payload: { attempt, jobAttempt: job.attempts, agentConfigVersionId: config.id, model: config.model, provider: config.provider, transport: runBase.transport },
        },
      ]);

      const { handoff, inputArtifacts, testPlan } = await this.buildHandoff(tx, {
        task,
        runId: run.id,
        agentId: agent.id,
        agentConfigVersionId: config.id,
        schemaId,
        maxTokens: config.maxTokensPerRun,
      });
      return {
        kind: 'started' as const,
        runId: run.id,
        traceId,
        organizationId: task.organizationId,
        projectId: task.projectId,
        taskId: task.id,
        attempt,
        agentId: agent.id,
        agentConfigVersionId: config.id,
        role: task.assigneeRole,
        model: config.model,
        provider: config.provider,
        systemInstructions: config.systemInstructions,
        maxTokensPerRun: config.maxTokensPerRun,
        handoff,
        inputArtifacts,
        policy,
        reviewers,
        resume,
        testPlan,
        taskKey: task.delegationKey,
      };
    }, TX_OPTIONS);
  }

  /**
   * REQ-48: the task has an open pull request waiting for a decision and an approved `quality_gate` approval naming
   * that pull request's reviewed head.
   */
  private async resumableQualityGate(tx: Prisma.TransactionClient, taskId: string): Promise<{ pullRequestId: string; policy: QualityPolicy | null } | null> {
    const pr = await tx.pullRequest.findFirst({
      where: { taskId, status: 'open', phase: 'awaiting_decision' },
      orderBy: { id: 'desc' },
      select: { id: true, headSha: true, reviewedHeadSha: true, gatePolicy: true },
    });
    if (!pr) return null;
    const approval = await tx.approval.findFirst({
      where: { kind: 'quality_gate', subjectType: 'task', subjectId: taskId, status: 'approved' },
      orderBy: { id: 'desc' },
      select: { payload: true },
    });
    const named = (approval?.payload as Partial<QualityGatePayload> | undefined)?.pullRequest;
    if (!named || named.id !== pr.id || named.headSha !== (pr.reviewedHeadSha ?? pr.headSha)) return null;
    const policy = qualityPolicySchema.safeParse(pr.gatePolicy);
    return { pullRequestId: pr.id, policy: policy.success ? policy.data : null };
  }

  /**
   * The reviewer preflight (REQ-32): for each review the policy enables, the oldest usable SECURITY or QA agent of the
   * organization (enabled, not archived or suspended, configured), preferring one that is not the task's assignee (spec
   * A-4). Phase 7: no dollar filter; only agents whose provider can review (A-1: not Codex), and among them one whose
   * provider is not exhausted (REQ-44). `exhausted` when every able reviewer of a required review waits for a reset
   * (until the earliest), `unsupported` when only Codex reviewers exist, `missing` when there is none.
   */
  private async pickReviewers(
    tx: Prisma.TransactionClient,
    input: { organizationId: string; assigneeAgentId: string; policy: QualityPolicy; exhausted: ReadonlyMap<ModelProvider, ProviderExhaustion> },
  ): Promise<{ kind: 'picked'; reviewers: StartedRun['reviewers'] } | { kind: 'missing' } | { kind: 'unsupported' } | { kind: 'exhausted'; until: Date }> {
    const picked: StartedRun['reviewers'] = {};
    const wanted: { kind: ReviewKind; role: 'SECURITY' | 'QA' }[] = [];
    if (input.policy.securityReview) wanted.push({ kind: 'security', role: 'SECURITY' });
    if (input.policy.qaReview) wanted.push({ kind: 'qa', role: 'QA' });
    let waitUntil: Date | null = null;
    for (const { kind, role } of wanted) {
      const candidates = await tx.agent.findMany({
        where: { organizationId: input.organizationId, role, enabled: true, archivedAt: null, suspendedAt: null, currentConfigVersionId: { not: null } },
        orderBy: { id: 'asc' },
        select: { id: true, currentConfigVersion: { select: { provider: true } } },
      });
      if (candidates.length === 0) return { kind: 'missing' };
      const able = candidates.filter((c) => c.currentConfigVersion && providerSupportsWorkspace(c.currentConfigVersion.provider, 'read'));
      if (able.length === 0) return { kind: 'unsupported' };
      const ready = able.filter((c) => !input.exhausted.has(c.currentConfigVersion?.provider ?? 'anthropic'));
      const choice = ready.find((c) => c.id !== input.assigneeAgentId) ?? ready[0];
      if (!choice) {
        const earliest = able
          .map((c) => input.exhausted.get(c.currentConfigVersion?.provider ?? 'anthropic')?.resetsAt)
          .filter((d): d is Date => d !== undefined)
          .sort((a, b) => a.getTime() - b.getTime())[0];
        if (earliest && (!waitUntil || earliest.getTime() > waitUntil.getTime())) waitUntil = earliest;
        continue;
      }
      picked[kind] = { agentId: choice.id };
    }
    if (waitUntil) return { kind: 'exhausted', until: waitUntil };
    return { kind: 'picked', reviewers: picked };
  }

  private async buildHandoff(
    tx: Prisma.TransactionClient,
    input: {
      task: Prisma.TaskGetPayload<{ include: { project: true } }>;
      runId: string;
      agentId: string;
      agentConfigVersionId: string;
      schemaId: AgentOutputSchemaId;
      maxTokens: number | null;
    },
  ): Promise<{ handoff: TaskHandoff; inputArtifacts: InputArtifactRef[]; testPlan: InputArtifactRef | null }> {
    const { task } = input;
    const directParent = task.parentTaskId
      ? await tx.task.findUnique({ where: { id: task.parentTaskId }, select: { output: true, assigneeRole: true, kind: true, parentTaskId: true } })
      : null;
    // Phase 6 (REQ-62, S-12): a release fix task's plan parent is the release task's parent (the Eng Lead task).
    const planParentId = directParent?.kind === 'release' ? directParent.parentTaskId : task.parentTaskId;
    const parent =
      directParent?.kind === 'release' && planParentId
        ? await tx.task.findUnique({ where: { id: planParentId }, select: { output: true, assigneeRole: true, kind: true, parentTaskId: true } })
        : directParent;
    const dependencies = await tx.taskDependency.findMany({
      where: { taskId: task.id, dependsOn: { status: 'succeeded' } },
      select: {
        dependsOn: {
          select: {
            id: true,
            title: true,
            assigneeRole: true,
            artifacts: {
              orderBy: { version: 'desc' },
              take: 1,
              select: { id: true, kind: true, version: true, title: true, schemaId: true, storageKey: true, sha256: true, sizeBytes: true },
            },
          },
        },
      },
      orderBy: { dependsOnTaskId: 'asc' },
    });
    // Engineering tasks are children of the Eng Lead task: its summary is the technical plan's (REQ-7).
    const parentSummary = (parent?.output as { summary?: unknown } | null)?.summary;
    const parentLabel = parent?.assigneeRole === 'ENGINEERING_LEAD' ? 'Technical plan' : 'CEO plan';
    const summary = [
      `Project "${task.project.name}".`,
      typeof parentSummary === 'string' ? `${parentLabel}: ${parentSummary}` : 'You are the first agent on this project.',
    ].join(' ');
    const requiredInputs: Record<string, unknown> = task.parentTaskId === null ? {} : { projectBrief: task.project.brief };
    if (directParent?.kind === 'release') {
      // The defects this fix task is for, as inert JSON (REQ-61, at most 10).
      requiredInputs.releaseDefects = (await fixDefectsForTask(tx, task)).map((d) => ({
        id: d.id,
        source: d.source,
        severity: d.severity,
        category: d.category,
        cwe: d.cwe,
        title: d.title,
        description: d.description,
        recommendation: d.recommendation,
        path: d.path,
        line: d.line,
      }));
    }
    // What the repository already has and which paths agents cannot change: the Eng Lead plans no scaffolding of it,
    // coding agents work inside it.
    if (task.assigneeRole === 'ENGINEERING_LEAD' || (input.schemaId === CODING_SCHEMA && isCodingRole(task.assigneeRole))) {
      const repository = await tx.repository.findUnique({ where: { projectId: task.projectId }, select: { origin: true, linkedScripts: true } });
      if (repository?.origin === 'linked') {
        // REQ-32 (C-19): no template description for a linked repository; its own root scripts instead (inert data).
        requiredInputs.linkedRepository = { note: LINKED_REPOSITORY_NOTE, scripts: scriptsOf(repository.linkedScripts), protectedPathPatterns: [...PROTECTED_PATH_PATTERNS] };
      } else {
        const template = this.projectTemplate();
        if (template) requiredInputs.projectTemplate = template;
      }
    }
    // REQ-9: refs only here (inside the transaction); content is loaded through the store after commit. A dependency
    // with an artifact is passed only as that artifact, never also as its raw output.
    // Engineering runs (REQ-6, REQ-7) also get the parent's latest technical plan, and UI/UX the project's latest backlog.
    const artifactSelect = { id: true, kind: true, version: true, title: true, schemaId: true, storageKey: true, sha256: true, sizeBytes: true } as const;
    const extra = [];
    if (parent?.assigneeRole === 'ENGINEERING_LEAD' && planParentId) {
      const plan = await tx.artifact.findFirst({ where: { taskId: planParentId, kind: 'technical_plan' }, orderBy: { version: 'desc' }, select: artifactSelect });
      if (plan) extra.push(plan);
    }
    if (task.assigneeRole === 'UI_UX') {
      const backlog = await tx.artifact.findFirst({
        where: { projectId: task.projectId, organizationId: task.organizationId, kind: 'backlog' },
        orderBy: { id: 'desc' },
        select: artifactSelect,
      });
      if (backlog) extra.push(backlog);
    }
    // The QA test plan (REQ-11): the project's latest requirements and backlog, plus the parent's technical plan.
    if (input.schemaId === TEST_PLAN_SCHEMA) {
      for (const kind of ['requirements', 'backlog'] as const) {
        const latest = await tx.artifact.findFirst({ where: { projectId: task.projectId, organizationId: task.organizationId, kind }, orderBy: { id: 'desc' }, select: artifactSelect });
        if (latest) extra.push(latest);
      }
    }
    const toRef = (a: { id: string; kind: ArtifactKind; version: number; title: string; schemaId: string; storageKey: string; sha256: string; sizeBytes: number }): InputArtifactRef => ({
      artifactId: a.id,
      kind: a.kind,
      version: a.version,
      title: a.title,
      schemaId: a.schemaId as AgentOutputSchemaId,
      storageKey: a.storageKey,
      sha256: a.sha256,
      sizeBytes: a.sizeBytes,
    });
    // REQ-12, S-6: a coding run's test plan dependency is never passed whole; its cases are filtered by task key later.
    const dependencyArtifacts = dependencies.flatMap((d) => d.dependsOn.artifacts);
    const planArtifact = input.schemaId === CODING_SCHEMA ? dependencyArtifacts.find((a) => a.kind === 'test_plan') : undefined;
    const testPlan = planArtifact ? toRef(planArtifact) : null;
    const seen = new Set<string>();
    const inputArtifacts: InputArtifactRef[] = [...dependencyArtifacts.filter((a) => a.kind !== 'test_plan' || input.schemaId !== CODING_SCHEMA), ...extra]
      .filter((a) => !seen.has(a.id) && seen.add(a.id))
      .map(toRef)
      .sort((a, b) => ARTIFACT_KINDS.indexOf(a.kind) - ARTIFACT_KINDS.indexOf(b.kind) || a.artifactId.localeCompare(b.artifactId));
    const withoutArtifact = dependencies.filter((d) => d.dependsOn.artifacts.length === 0).map((d) => d.dependsOn.id);
    if (withoutArtifact.length > 0) {
      const outputs = await tx.task.findMany({ where: { id: { in: withoutArtifact } }, select: { title: true, assigneeRole: true, output: true }, orderBy: { id: 'asc' } });
      requiredInputs.dependencyOutputs = outputs.map((d) => ({ title: d.title, role: d.assigneeRole, output: d.output }));
    }
    // What this attempt was given (the latest attempt wins).
    await tx.task.update({ where: { id: task.id }, data: { artifactInputIds: inputArtifacts.map((a) => a.artifactId) } });

    const handoff: TaskHandoff = {
      handoffId: input.runId,
      organizationId: task.organizationId,
      projectId: task.projectId,
      taskId: task.id,
      fromAgentId: task.createdByAgentId,
      toAgentId: input.agentId,
      agentConfigVersionId: input.agentConfigVersionId,
      objective: task.objective,
      context: {
        summary,
        // No storage key on the handoff (S7): only this process reads the store.
        artifactRefs: inputArtifacts.map((a) => ({ artifactId: a.artifactId, kind: a.kind, version: a.version, sha256: a.sha256 })),
      },
      requiredInputs,
      expectedOutput: { schemaId: input.schemaId, schemaVersion: AGENT_OUTPUT_SCHEMAS[input.schemaId].version },
      acceptanceCriteria: task.acceptanceCriteria,
      limits: {
        maxIterations: MAX_MODEL_CALLS,
        timeoutSeconds: Math.round(this.runTimeoutMsFor(task.assigneeRole, input.schemaId) / 1000),
        maxTokens: input.maxTokens,
      },
      idempotencyKey: taskIdempotencyKey(task.id),
    };
    return { handoff, inputArtifacts, testPlan };
  }

  /**
   * Records the run's cost and events, applies the post-call budget check, and accepts, retries or fails the
   * task. Without the lease, or for a task already terminal, only cost and events are recorded (idempotent).
   */
  async completeRun(job: ClaimedJob, started: StartedRun, executed: ExecutedRun): Promise<ProcessOutcome> {
    const { result } = executed;
    const { result: checked, stored } = await this.prepareAcceptance(started, result, executed.acceptanceContext, executed.engineering);
    return this.recordCompletion(job, started, checked, stored, executed.preflightBudget, executed.engineering);
  }

  /**
   * Before the completion transaction (REQ-10, REQ-14): re-run Zod, the size cap and the acceptance checks on a
   * "succeeded" result (a mismatch is `validation_error`, not retryable), then write a planning output's object to
   * the store. The object is written before the row that references it: if the run is then not accepted (lost lease,
   * cancelled project, budget) or the transaction fails, an orphan object remains for `artifacts:gc`, never a row
   * without content. A failed write fails the run `storage_error` (retryable); its paid calls are still recorded.
   */
  private async prepareAcceptance(
    started: StartedRun,
    result: AgentRunResult,
    acceptanceContext: OutputAcceptanceContext,
    engineering?: CodingOutcome,
  ): Promise<{ result: AgentRunResult; stored: StoredArtifact | null }> {
    if (result.status !== 'succeeded') return { result, stored: null };
    // A quality-gate decision stores nothing yet: the code change is stored when the resume run merges it.
    if (engineering?.decision) return { result, stored: null };
    const schemaId = started.handoff.expectedOutput.schemaId;
    const log = runLogger(this.logger, { organizationId: started.organizationId, runId: started.runId, traceId: started.traceId });
    const check = validateAgentOutput(schemaId, result.output, acceptanceContext);
    if (!check.ok) {
      log.warn({ issueCount: check.issues.length }, 'Output failed the orchestrator re-check');
      return {
        result: {
          ...result,
          status: 'failed',
          output: undefined,
          failure: {
            category: 'validation_error',
            message: `The orchestrator rejected the agent's output (${check.issues[0] ?? 'invalid'}).`.slice(0, 500),
            retryable: false,
          },
        },
        stored: null,
      };
    }
    const kind = artifactKindForSchema(schemaId);
    if (!kind) return { result: { ...result, output: check.value }, stored: null };
    // A code change is stored with the orchestrator's delivery record (merged pull request, diff stats); a coding run
    // reports success only once its pull request is merged.
    let content: unknown = check.value;
    if (kind === 'code_change') {
      const merged = engineering?.merged;
      const noChange = engineering?.noChange;
      // ADR 0014: a no-change result is stored with `delivery: null` and its rationale; a merge with its delivery record
      // and, from Phase 5, its quality record (REQ-50).
      const parsed = noChange
        ? codeChangeArtifactSchema.safeParse({ ...(check.value as object), delivery: null, noChange: { rationale: noChange.rationale } })
        : merged
          ? codeChangeArtifactSchema.safeParse({
              ...(check.value as object),
              delivery: { pullRequestNumber: merged.number, branch: merged.branch, mergedSha: merged.sha, files: merged.diffStats },
              ...(engineering?.quality ? { quality: engineering.quality } : {}),
            })
          : null;
      if (!parsed?.success) {
        log.error({ taskId: started.taskId }, 'A coding run succeeded without a recorded merge');
        return {
          result: { ...result, status: 'failed', output: undefined, failure: { category: 'tool_error', message: 'The change was not merged.', retryable: true } },
          stored: null,
        };
      }
      content = parsed.data;
    }
    const artifactId = uuidv7();
    const storageKey = artifactStorageKey({ organizationId: started.organizationId, projectId: started.projectId, artifactId });
    try {
      const { sha256, size } = await this.artifactStore.put(storageKey, Buffer.from(JSON.stringify(content), 'utf8'));
      return {
        result: { ...result, output: check.value },
        stored: { artifactId, kind, schemaId, schemaVersion: AGENT_OUTPUT_SCHEMAS[schemaId].version, storageKey, sha256, sizeBytes: size },
      };
    } catch (error) {
      log.error({ artifactId, taskId: started.taskId, code: error instanceof ArtifactStoreError ? error.code : 'unknown' }, 'Could not store the artifact');
      return {
        result: {
          ...result,
          status: 'failed',
          output: undefined,
          failure: { category: 'storage_error', message: 'The document could not be saved; the task will be retried.', retryable: true },
        },
        stored: null,
      };
    }
  }

  private async recordCompletion(
    job: ClaimedJob,
    started: StartedRun,
    result: AgentRunResult,
    stored: StoredArtifact | null,
    preflightBudget: ExecutedRun['preflightBudget'],
    engineering?: CodingOutcome,
  ): Promise<ProcessOutcome> {
    const log = runLogger(this.logger, { organizationId: started.organizationId, runId: started.runId, traceId: started.traceId });
    const outcome = await this.prisma.$transaction(async (tx): Promise<ProcessOutcome> => {
      const locked = await lockJob(tx, job.id);
      const held = holdsLease(locked, job);
      await lockProject(tx, started.projectId);
      const eventCtx = { organizationId: started.organizationId, runId: started.runId, traceId: started.traceId };

      if (result.calls.length > 0) {
        await tx.costRecord.createMany({
          data: result.calls.map((call) => ({
            organizationId: started.organizationId,
            projectId: started.projectId,
            taskId: started.taskId,
            runId: started.runId,
            agentId: started.agentId,
            agentConfigVersionId: started.agentConfigVersionId,
            provider: call.provider,
            model: call.model,
            transport: call.transport,
            inputTokens: call.usage.inputTokens,
            outputTokens: call.usage.outputTokens,
            cacheReadTokens: call.usage.cacheReadTokens,
            cacheWriteTokens: call.usage.cacheWriteTokens,
            costUsd: call.costUsd,
            costSource: call.costSource,
          })),
        });
      }
      await writeEvents(tx, eventCtx, runtimeEvents(result.events));
      // REQ-50: a completed model call ends a run of usage-window deferrals. A call refused with the rate-limit signal is
      // in `calls` when it reported usage, but it completed nothing (CR-9): it never resets the count.
      if (held && result.calls.some((call) => !call.rateLimited)) await resetJobDeferrals(tx, job.id);

      const task = await tx.task.findUniqueOrThrow({ where: { id: started.taskId } });
      const run = await tx.agentRun.findUniqueOrThrow({ where: { id: started.runId } });
      const engineeringData: Prisma.AgentRunUpdateInput = engineering
        ? {
            failureDetail: result.status === 'succeeded' ? null : engineering.failureDetail,
            // ADR 0020: the finer reason and the missing permission, only with the detail they belong to (DB check).
            failureReason: result.status !== 'succeeded' && engineering.failureDetail === 'provider_refused' ? engineering.failureReason : null,
            failurePermission: result.status !== 'succeeded' && engineering.failureDetail === 'github_permission_missing' ? engineering.failurePermission : null,
            failureIncompatibleReason: result.status !== 'succeeded' && engineering.failureDetail === 'link_incompatible' ? engineering.failureIncompatibleReason : null,
            failureStatusDetail: result.status !== 'succeeded' && engineering.failureDetail === 'github_connection_invalid' ? engineering.failureStatusDetail : null,
            guardrailReasons: (result.status === 'succeeded' ? [] : engineering.guardrailReasons) as unknown as Prisma.InputJsonValue,
            failedStep: result.status === 'succeeded' ? null : engineering.failedStep,
          }
        : {};
      const finishRun = (data: Prisma.AgentRunUpdateInput) =>
        tx.agentRun.update({ where: { id: started.runId }, data: { finishedAt: new Date(), costUnknown: result.costUnknown, ...engineeringData, ...data } });
      const finished = (payload: Record<string, unknown>) => writeEvents(tx, eventCtx, [{ type: 'run.finished', payload }]);
      const resolve = () => resolveProject(tx, { projectId: started.projectId, queue: this.queue });

      // Post-call token check on every path that made a model call (normal, cancelled, late), after the cost above is
      // recorded, so a run that is not accepted still suspends an agent that went over its tokens-per-run limit.
      let budgetReason: Awaited<ReturnType<typeof checkPostCall>> = null;
      let budgetPayload: Record<string, unknown> = {};
      if (result.calls.length > 0) {
        const runTokens = result.calls.reduce((sum, call) => sum + totalTokens(call.usage), 0);
        budgetReason = checkPostCall({ runTokens, maxTokensPerRun: started.maxTokensPerRun });
        budgetPayload = { runTokens, maxTokensPerRun: started.maxTokensPerRun };
      } else if (preflightBudget) {
        budgetReason = 'max_tokens_per_run';
        budgetPayload = { estimatedTokens: preflightBudget.estimatedTokens, maxTokensPerRun: started.maxTokensPerRun };
      }
      const suspendForBudget = async () => {
        if (!budgetReason) return;
        await writeEvents(tx, eventCtx, [{ type: 'budget.blocked', payload: { scope: 'agent', reason: budgetReason, ...budgetPayload, phase: preflightBudget ? 'pre' : 'post' } }]);
        await suspendAgent(tx, { organizationId: started.organizationId, agentId: started.agentId, reason: budgetReason, runId: started.runId, projectId: started.projectId });
      };

      if (!held || isTerminalTaskStatus(task.status) || run.status !== 'running') {
        if (run.status === 'running') {
          await finishRun({ status: 'cancelled', failureMessage: 'The worker lost its lease; this result was not used.', retryable: false });
        }
        if (held && locked) await finishJob(tx, job.id, 'done');
        // The task belongs to another attempt now; only the agent is held to its budget.
        await suspendForBudget();
        await finished({ status: run.status === 'running' ? 'cancelled' : run.status, outcome: result.status, accepted: false, late: true });
        return 'late';
      }

      // REQ-7: decided from the project status under its lock, not from why the run stopped. A result arriving for a
      // cancelled project is not accepted, even if valid (A-9); its cost is recorded above and the agent budget
      // still applies.
      const project = await tx.project.findUniqueOrThrow({ where: { id: started.projectId }, select: { status: true } });
      // A coding run whose pull request was merged is accepted even for a cancelling project: the merge is the truth
      // and is never undone (REQ-24); the project still becomes cancelled once nothing runs.
      const mergedTruth = result.status === 'succeeded' && engineering?.merged != null;
      const decision = result.status === 'succeeded' ? (engineering?.decision ?? null) : null;
      if ((project.status === 'cancelling' || project.status === 'cancelled') && !mergedTruth) {
        if (decision) {
          // The pull request kept open for a decision closes with the cancel (its defects become obsolete by trigger).
          await tx.pullRequest.updateMany({ where: { id: decision.pullRequestId, status: 'open' }, data: { status: 'closed', closedReason: 'cancelled', closedAt: new Date(), phase: null } });
        }
        await finishRun({
          status: 'cancelled',
          failureCategory: 'cancelled_by_owner',
          failureMessage: 'The project was cancelled; this run was stopped and its result was not used.',
          retryable: false,
        });
        await transitionTask(tx, task.id, 'running', 'cancelled');
        await finishJob(tx, job.id, 'done');
        await suspendForBudget();
        await finished({ status: 'cancelled', outcome: result.status, accepted: false, cancelledByOwner: true });
        await resolve();
        return 'cancelled';
      }

      // REQ-46: the decision is written in this one transaction with the run's end: the pull request waits, the run is
      // needs_input, the task awaits approval behind one pending quality_gate approval, the job is done. The post-call
      // budget check still applies to the coding agent (suspension), but the decision stands (the owner decides).
      if (decision) {
        await suspendForBudget();
        await tx.pullRequest.updateMany({ where: { id: decision.pullRequestId, status: 'open' }, data: { phase: 'awaiting_decision' } });
        await finishRun({ status: 'needs_input', failureDetail: null, failureReason: null, failurePermission: null, failureIncompatibleReason: null, failureStatusDetail: null, guardrailReasons: [], failedStep: null });
        await transitionTask(tx, task.id, 'running', 'awaiting_approval');
        const approval = await tx.approval.create({
          data: {
            organizationId: started.organizationId,
            kind: 'quality_gate',
            subjectType: 'task',
            subjectId: task.id,
            projectId: started.projectId,
            payload: decision.payload as unknown as Prisma.InputJsonObject,
          },
          select: { id: true },
        });
        await finishJob(tx, job.id, 'done');
        await writeEvents(tx, eventCtx, [
          {
            type: 'gate.decided',
            payload: { approvalId: approval.id, pullRequestId: decision.pullRequestId, stoppedBecause: decision.payload.stoppedBecause, round: decision.payload.rounds, defectCount: decision.payload.blockingDefectCount },
          },
        ]);
        await finished({ status: 'needs_input', accepted: false });
        await resolve();
        return 'needs_input';
      }

      // REQ-56 (A-34): a merged coding run is recorded as succeeded even when its post-call check fails; the agent is still
      // suspended with the budget.blocked event.
      if (budgetReason && mergedTruth) await suspendForBudget();
      if (budgetReason && !mergedTruth) {
        await finishRun({
          status: 'budget_exceeded',
          failureMessage: preflightBudget
            ? `The prompt is about ${preflightBudget.estimatedTokens} tokens, over the agent's limit of ${started.maxTokensPerRun} per run; no model call was made.`
            : `The run used ${String(budgetPayload.runTokens)} tokens, over the agent's limit of ${started.maxTokensPerRun}.`,
          retryable: false,
        });
        await blockTask(tx, task.id, 'running', 'budget_exceeded');
        await suspendForBudget();
        await finishJob(tx, job.id, 'done');
        await finished({ status: 'budget_exceeded', outcome: result.status, accepted: false });
        await resolve();
        return 'budget_exceeded';
      }

      // Phase 7 (REQ-45, REQ-46): the provider's usage window was exhausted during the run (the call or a nested review).
      // Never a failure: the run ends deferred, the task goes back in line with its attempt refunded, the job waits for the
      // reset plus jitter with its attempt refunded. After USAGE_DEFERRAL.maxConsecutiveDeferrals signal deferrals with no
      // completed call, the next one fails retryable (REQ-50: a misclassified signal cannot loop forever).
      if (result.status === 'deferred') {
        const deferral = result.deferral ?? { provider: started.provider, window: null, resetsAt: null, limitType: null };
        // QA-1: a preflight exhaustion (no call hit the signal) neither counts nor fails.
        const counted = !result.deferralPreflight;
        const prior = counted ? await jobDeferrals(tx, job.id) : 0;
        if (counted && prior >= USAGE_DEFERRAL.maxConsecutiveDeferrals) {
          const message = `${MODEL_PROVIDER_LABELS[deferral.provider]} kept reporting its usage limit as reached; the run failed so it cannot wait forever.`;
          const retry = locked !== null && locked.attempts < locked.maxAttempts;
          await finishRun({ status: 'failed', failureCategory: 'model_error', failureMessage: message, retryable: true });
          await finished({ status: 'failed', failureCategory: 'model_error', accepted: false, retry, deferrals: prior });
          if (retry) {
            await transitionTask(tx, task.id, 'running', 'queued');
            await requeueJob(tx, job.id, { delayMs: backoffMs(locked.attempts), lastError: message, deferrals: 'reset' });
            return 'retry';
          }
          await transitionTask(tx, task.id, 'running', 'failed');
          await finishJob(tx, job.id, 'dead', message);
          await resolve();
          return 'failed';
        }
        const runAfter = deferralRunAfter(deferral.resetsAt, new Date());
        await finishRun({
          status: 'deferred',
          failureCategory: 'provider_rate_limited',
          failureMessage: (result.failure?.message ?? 'The usage window was exhausted.').slice(0, 500),
          retryable: true,
          failureDetail: null,
          guardrailReasons: [],
          failedStep: null,
          ...deferralFields(deferral),
        });
        await writeEvents(tx, eventCtx, [
          {
            type: 'run.deferred',
            payload: { provider: deferral.provider, window: deferral.window, resetsAt: deferral.resetsAt?.toISOString() ?? null, runAfter: runAfter.toISOString(), limitType: deferral.limitType },
          },
        ]);
        // Q-3: a deferred run spends no attempt: the task's counter goes back, and so does the job's.
        await transitionTask(tx, task.id, 'running', 'queued', { attempts: Math.max(0, started.attempt - 1) });
        await requeueJob(tx, job.id, { delayMs: 0, runAfter, refundAttempt: true, lastError: 'Waiting for a usage window to reset', ...(counted ? { deferrals: 'increment' as const } : {}) });
        await finished({ status: 'deferred', accepted: false, provider: deferral.provider, window: deferral.window });
        return 'deferred';
      }

      // Phase 5 (REQ-32, REQ-41): a required reviewer was unusable: the task is blocked, not retried.
      if (result.status !== 'succeeded' && result.status !== 'cancelled' && engineering?.block) {
        const failure = result.failure ?? { category: 'tool_error' as const, message: 'A required reviewer was unavailable.', retryable: false };
        await finishRun({ status: 'failed', failureCategory: failure.category, failureMessage: failure.message, retryable: false, failureDetail: 'review_unavailable', failureReason: null, failurePermission: null, failureIncompatibleReason: null, failureStatusDetail: null });
        await blockTask(tx, task.id, 'running', engineering.block);
        await finishJob(tx, job.id, 'done');
        await finished({ status: 'failed', failureCategory: failure.category, accepted: false, retry: false });
        await resolve();
        return 'blocked';
      }

      if (result.status === 'cancelled') {
        await finishRun({ status: 'cancelled', failureMessage: 'The worker stopped during the run; the task will be retried.', retryable: true });
        await transitionTask(tx, task.id, 'running', 'queued');
        await requeueJob(tx, job.id, { delayMs: 0, refundAttempt: true, lastError: 'Worker stopped during the run' });
        await finished({ status: 'cancelled', accepted: false });
        return 'requeued';
      }

      if (result.status === 'succeeded') {
        await finishRun({ status: 'succeeded' });
        await transitionTask(tx, task.id, 'running', 'succeeded', { output: result.output as Prisma.InputJsonValue });
        if (stored) {
          // Version per task, computed under the project lock taken above.
          const latest = await tx.artifact.aggregate({ where: { taskId: task.id }, _max: { version: true } });
          const version = (latest._max.version ?? 0) + 1;
          await tx.artifact.create({
            data: {
              id: stored.artifactId,
              organizationId: started.organizationId,
              projectId: started.projectId,
              taskId: task.id,
              runId: started.runId,
              kind: stored.kind,
              schemaId: stored.schemaId,
              schemaVersion: stored.schemaVersion,
              version,
              title: task.title,
              storageKey: stored.storageKey,
              sha256: stored.sha256,
              sizeBytes: stored.sizeBytes,
              createdByAgentId: started.agentId,
            },
          });
          await writeEvents(tx, eventCtx, [
            {
              type: 'artifact.created',
              payload: { artifactId: stored.artifactId, kind: stored.kind, version, sizeBytes: stored.sizeBytes, sha256: stored.sha256 },
            },
          ]);
        }
        if (started.role === 'ENGINEERING_LEAD') {
          if (!stored) throw new Error('An Engineering Lead output is always stored as a technical_plan artifact');
          await createEngineeringTasks(tx, {
            organizationId: started.organizationId,
            projectId: started.projectId,
            parentTaskId: task.id,
            engineeringLeadAgentId: started.agentId,
            output: result.output as EngineeringLeadTechnicalPlanOutput,
            technicalPlanArtifactId: stored.artifactId,
          });
        }
        if (started.role === 'CEO') {
          await createDelegatedTasks(tx, {
            organizationId: started.organizationId,
            projectId: started.projectId,
            parentTaskId: task.id,
            ceoAgentId: started.agentId,
            output: result.output as CeoDelegationOutput,
          });
        }
        await finishJob(tx, job.id, 'done');
        await finished({ status: 'succeeded', accepted: true });
        await resolve();
        return 'succeeded';
      }

      const failure = result.failure ?? { category: 'model_error' as const, message: 'The run failed.', retryable: true };
      // Job.maxAttempts governs retries; Task.maxAttempts is the same number, stored for display only.
      const retry = failure.retryable && locked !== null && locked.attempts < locked.maxAttempts;
      await finishRun({
        status: result.status === 'timed_out' ? 'timed_out' : 'failed',
        failureCategory: failure.category,
        failureMessage: failure.message,
        retryable: failure.retryable,
      });
      await finished({ status: result.status, failureCategory: failure.category, accepted: false, retry });
      if (retry) {
        await transitionTask(tx, task.id, 'running', 'queued');
        await requeueJob(tx, job.id, { delayMs: backoffMs(locked.attempts), lastError: failure.message });
        return 'retry';
      }
      await transitionTask(tx, task.id, 'running', 'failed');
      await finishJob(tx, job.id, 'dead', failure.message);
      await resolve();
      return 'failed';
    }, TX_OPTIONS);
    log.info({ outcome, status: result.status, calls: result.calls.length, failure: result.failure?.category }, 'Run finished');
    return outcome;
  }

  /** Closes runs whose worker lost its lease and puts their jobs back in line (or dead-letters the last attempt). */
  async reapExpiredLeases(limit = 20): Promise<number> {
    let reaped = 0;
    // Run jobs only: repository and deploy jobs have their own queues and lanes (C-3); never dead-lettered here.
    for (const jobId of await expiredLeaseJobIds(this.prisma, this.queue, limit, 'run_task')) {
      const abandoned: string[] = [];
      /** Pull requests the last attempt's failure closes in the database; closed on GitHub after the commit. */
      const closedPullRequests: string[] = [];
      const done = await this.prisma.$transaction(async (tx) => {
        const locked = await lockJob(tx, jobId);
        if (!locked || locked.status !== 'leased' || !locked.expired) return false;
        const job = await tx.job.findUniqueOrThrow({ where: { id: jobId }, select: { payload: true } });
        const taskId = (job.payload as { taskId?: string }).taskId;
        const task = taskId ? await tx.task.findUnique({ where: { id: taskId } }) : null;
        if (!task) {
          await finishJob(tx, jobId, 'dead', 'Task not found');
          return true;
        }
        await lockProject(tx, task.projectId);
        const project = await tx.project.findUniqueOrThrow({ where: { id: task.projectId }, select: { status: true } });
        const stale = await tx.agentRun.findMany({ where: { taskId: task.id, status: 'running' } });
        abandoned.push(...stale.map((run) => run.id));
        if (project.status === 'cancelling' || project.status === 'cancelled') {
          // The worker died while the owner was cancelling: finish the cancel (E9).
          for (const run of stale) {
            await tx.agentRun.update({
              where: { id: run.id },
              data: {
                status: 'cancelled',
                failureCategory: 'cancelled_by_owner',
                failureMessage: 'The project was cancelled while the worker running this attempt stopped responding.',
                retryable: false,
                finishedAt: new Date(),
              },
            });
            await writeEvents(tx, { organizationId: run.organizationId, runId: run.id, traceId: run.traceId }, [
              { type: 'run.finished', payload: { status: 'cancelled', accepted: false, leaseExpired: true, cancelledByOwner: true } },
            ]);
          }
          if (task.status === 'running' || task.status === 'queued') await transitionTask(tx, task.id, task.status, 'cancelled');
          await finishJob(tx, jobId, 'done');
          await settleCancellingProject(tx, task.projectId);
          return true;
        }
        for (const run of stale) {
          await tx.agentRun.update({
            where: { id: run.id },
            data: { status: 'failed', failureCategory: 'timeout', failureMessage: LEASE_EXPIRED_MESSAGE, retryable: true, finishedAt: new Date() },
          });
          await writeEvents(tx, { organizationId: run.organizationId, runId: run.id, traceId: run.traceId }, [
            { type: 'run.finished', payload: { status: 'failed', failureCategory: 'timeout', accepted: false, leaseExpired: true } },
          ]);
        }
        if (isTerminalTaskStatus(task.status)) {
          await finishJob(tx, jobId, 'done');
        } else if (locked.attempts >= locked.maxAttempts) {
          const open = await tx.pullRequest.findMany({ where: { taskId: task.id, status: 'open' }, select: { id: true } });
          closedPullRequests.push(...open.map((pr) => pr.id));
          // Closes the task's open pull request (one awaiting its decision included) and cancels a pending gate.
          await transitionTask(tx, task.id, task.status, 'failed');
          await finishJob(tx, jobId, 'dead', 'Lease expired on the last attempt');
          await resolveProject(tx, { projectId: task.projectId, queue: this.queue });
        } else {
          if (task.status === 'running') await transitionTask(tx, task.id, 'running', 'queued');
          await requeueJob(tx, jobId, { delayMs: backoffMs(locked.attempts), lastError: 'Lease expired' });
        }
        return true;
      }, TX_OPTIONS);
      if (done) {
        reaped++;
        this.logger.warn({ jobId }, 'Reclaimed a job whose lease expired');
        // The stopped worker's workspace, git dir and containers for those runs (QA-1), after the commit.
        for (const runId of abandoned) await this.engineering?.cleanupRun(runId);
        for (const pullRequestId of closedPullRequests) await this.engineering?.closeOnProvider(pullRequestId);
      }
    }
    return reaped;
  }
}
