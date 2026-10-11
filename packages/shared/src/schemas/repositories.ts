import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import {
  CHECK_RUN_TRIGGERS,
  CHECK_RUN_STATUSES,
  CHECK_STEPS,
  GATE_SKIP_REASONS,
  GATE_STATUSES,
  type GateSkipReason,
  type GateStatus,
  QUALITY_GATES,
  type QualityPolicy,
  type ReviewKind,
  type ReviewSkipReason,
  type ReviewVerdict,
  SANDBOX_STEPS,
  SEVERITIES,
  TASK_GATE_STATES,
  MERGE_STATES,
  type PullRequestStatus,
  RUN_FAILURE_DETAILS,
  TASK_MAX_ATTEMPTS,
  type CheckRunStatus,
  type CheckStep,
  PROJECT_STATUSES,
  PULL_REQUEST_CHECK_STEPS,
  PULL_REQUEST_CLOSED_REASONS,
  PULL_REQUEST_STATUSES,
  REPOSITORY_PROVIDERS,
  REPOSITORY_STATUSES,
  REPOSITORY_ORIGINS,
  INCOMPATIBLE_REASONS,
  RETARGET_FAILURE_DETAILS,
  TASK_STATUSES,
} from '../orchestration.ts';
import { TARGET_CHANGE_BLOCKED_REASONS } from './github.ts';
import { engineerCodeChangeOutputSchema } from './agent-outputs.ts';
import { isoDateTimeSchema, paginationQuerySchema } from './common.ts';
import { diffStatsSchema } from './diff-stats.ts';
import { qualityPolicySchema } from './quality.ts';
import { pullRequestReviewSchema } from './reviews.ts';

/**
 * Phase 4 repositories, pull requests and checks (read-only API; the worker alone writes them). Agent-authored text
 * (titles, summaries, branch names derived from keys, file paths, logs) is data: render it as text only. External
 * URLs exist for the `github` provider only (open them with rel="noopener noreferrer").
 */

const shaSchema = z.string().regex(/^[0-9a-f]{40}$/);
/** Links to the provider (GitHub only): https only, so a stored value can never be a `javascript:` or `http:` link. */
const externalUrlSchema = z.url({ protocol: /^https$/ });

/** GET /repositories: newest first, 50 per page by default (at most 100). */
export const repositoryListQuerySchema = paginationQuerySchema.extend({
  limit: paginationQuerySchema.shape.limit.unwrap().default(50),
});
export type RepositoryListQuery = z.infer<typeof repositoryListQuerySchema>;

export const pullRequestCountsSchema = z.object({
  open: z.number().int().nonnegative(),
  merged: z.number().int().nonnegative(),
  closed: z.number().int().nonnegative(),
});
export type PullRequestCounts = z.infer<typeof pullRequestCountsSchema>;

export const repositorySummarySchema = z.object({
  id: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string(), status: z.enum(PROJECT_STATUSES) }),
  /** `local` (bare repository on the worker host, the default) or `github`. */
  provider: z.enum(REPOSITORY_PROVIDERS),
  /** ADR 0018: `created` from the project template or `linked` by an Owner or Admin. */
  origin: z.enum(REPOSITORY_ORIGINS),
  name: z.string(),
  /** GitHub's default branch (display only); `main` for created repositories. */
  defaultBranch: z.string(),
  /** ADR 0018: the branch agents branch from, open pull requests against and merge into. `main` for created repositories. */
  targetBranch: z.string(),
  /** A target branch change waiting for the worker (status `provisioning` meanwhile); null otherwise. */
  pendingTargetBranch: z.string().nullable(),
  /** GitHub login of the repository's owner; null for local repositories. */
  githubOwner: z.string().nullable(),
  /** Why the last target change failed (the target stayed unchanged); null when none failed since the last success. */
  retargetFailureDetail: z.enum(RETARGET_FAILURE_DETAILS).nullable(),
  /** The branch that last failed target change asked for, and when (with `retargetFailureDetail`). */
  retargetFailedBranch: z.string().nullable(),
  retargetFailedAt: isoDateTimeSchema.nullable(),
  /** `failureDetail` link_incompatible: which compatibility rule failed. */
  incompatibleReason: z.enum(INCOMPATIBLE_REASONS).nullable(),
  /** Linked repositories: whether the link created the target branch on GitHub. False for created repositories. */
  createdTargetBranch: z.boolean(),
  /** Linked repositories after their check: optional steps the repository has scripts for; null before and for created ones. */
  checkCapabilities: z.object({ lint: z.boolean(), smoke: z.boolean() }).nullable(),
  /** `provisioning` while the first coding run creates it; `failed` when that failed (the run is retried). */
  status: z.enum(REPOSITORY_STATUSES),
  /** The repository on GitHub; null for the local provider. */
  externalUrl: externalUrlSchema.nullable(),
  /** Version of the project template a created repository started from; null for linked repositories. */
  templateVersion: z.number().int().positive().nullable(),
  pullRequestCounts: pullRequestCountsSchema,
  /** The target branch's current commit as last recorded by the orchestrator (null before provisioning finished). */
  mainSha: shaSchema.nullable(),
  /** `failed` repositories: why (provider_refused, provider_not_found, branch_protection_unavailable, provider_unavailable). */
  failureDetail: z.enum(RUN_FAILURE_DETAILS).nullable(),
  /** The task whose run created (or tried to create) the repository. */
  provisioningTaskId: z.uuid().nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type RepositorySummary = z.infer<typeof repositorySummarySchema>;

export const repositoryListResponseSchema = z.object({ items: z.array(repositorySummarySchema), nextCursor: z.uuid().nullable() });
export type RepositoryListResponse = z.infer<typeof repositoryListResponseSchema>;

/**
 * The checks of a pull request's current head: the latest result of each step on `headSha`. `state` is `pending`
 * while a step of an open pull request has no result yet (and none failed), `not_run` when a merged or closed pull
 * request has steps that never ran (for example closed by a cancel mid-checks), `failed` when any step did not pass
 * (failed, timed_out, error), `passed` when every step passed or was skipped. Phase 5 pull requests are summarized over
 * the six CHECK_STEPS; pre-Phase-5 ones over PHASE4_CHECK_STEPS (install, build, test).
 */
export const CHECK_SUMMARY_STATES = ['pending', 'not_run', 'passed', 'failed'] as const;
export type CheckSummaryState = (typeof CHECK_SUMMARY_STATES)[number];
export const checkSummarySchema = z.object({
  state: z.enum(CHECK_SUMMARY_STATES),
  steps: z.array(z.object({ step: z.enum(CHECK_STEPS), status: z.enum(CHECK_RUN_STATUSES).nullable() })),
});
export type CheckSummary = z.infer<typeof checkSummarySchema>;

/**
 * Computes the check summary from a head's check runs (any order; the latest per step wins). `pullRequestStatus`
 * (default open) turns missing results of a merged or closed pull request into `not_run` instead of `pending`.
 */
export function summarizeChecks(
  runs: readonly { step: CheckStep; status: CheckRunStatus; createdAt: string | Date; id: string }[],
  pullRequestStatus: PullRequestStatus = 'open',
  stepList: readonly CheckStep[] = PULL_REQUEST_CHECK_STEPS,
): CheckSummary {
  const latest = new Map<CheckStep, { status: CheckRunStatus; key: string }>();
  for (const run of runs) {
    const key = `${new Date(run.createdAt).toISOString()}|${run.id}`;
    const seen = latest.get(run.step);
    if (!seen || key > seen.key) latest.set(run.step, { status: run.status, key });
  }
  const steps = stepList.map((step) => ({ step, status: latest.get(step)?.status ?? null }));
  const ok = (status: CheckRunStatus | null) => status === 'passed' || status === 'skipped';
  const state: CheckSummaryState = steps.some((s) => s.status !== null && !ok(s.status))
    ? 'failed'
    : steps.every((s) => ok(s.status))
      ? 'passed'
      : pullRequestStatus === 'open'
        ? 'pending'
        : 'not_run';
  return { state, steps };
}

export const pullRequestTaskRefSchema = z.object({
  id: z.uuid(),
  title: z.string(),
  assigneeRole: z.enum(AGENT_ROLES),
  status: z.enum(TASK_STATUSES),
  delegationKey: z.string().nullable(),
});

/** A pull request in a list (repository detail, project task). */
export const pullRequestSummarySchema = z.object({
  id: z.uuid(),
  repositoryId: z.uuid(),
  /** Per repository; on GitHub the GitHub number. */
  number: z.number().int().positive(),
  /** Model-derived: the task title. Plain text. */
  title: z.string(),
  /** `task/<delegationKey>-<attempt>`. */
  branch: z.string(),
  status: z.enum(PULL_REQUEST_STATUSES),
  closedReason: z.enum(PULL_REQUEST_CLOSED_REASONS).nullable(),
  /** One word for where it stands (Phase 4 UX §1.6): an open phase, merged, or why it was closed. */
  mergeState: z.enum(MERGE_STATES),
  task: pullRequestTaskRefSchema,
  /** The run attempt that opened it. */
  attempt: z.number().int().positive(),
  headSha: shaSchema,
  /** The squash commit on the default branch once merged. */
  mergedSha: shaSchema.nullable(),
  externalUrl: externalUrlSchema.nullable(),
  checks: checkSummarySchema,
  /** Number of changed files (diff stats). */
  changedFiles: z.number().int().nonnegative(),
  /** ADR 0018 (C-27): the branch it targets (recorded at open; the repository's target branch for older pull requests). */
  baseBranch: z.string(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  mergedAt: isoDateTimeSchema.nullable(),
  closedAt: isoDateTimeSchema.nullable(),
});
export type PullRequestSummary = z.infer<typeof pullRequestSummarySchema>;

/** A branch, derived from the pull requests (A-9): one per pull request, newest first. */
export const repositoryBranchSchema = z.object({
  name: z.string(),
  pullRequestId: z.uuid(),
  pullRequestNumber: z.number().int().positive(),
  status: z.enum(PULL_REQUEST_STATUSES),
  headSha: shaSchema,
});
export type RepositoryBranch = z.infer<typeof repositoryBranchSchema>;

/** GET /repositories/:id: pull requests newest first, 50 per page by default (at most 100). */
export const repositoryDetailQuerySchema = repositoryListQuerySchema;
export type RepositoryDetailQuery = z.infer<typeof repositoryDetailQuerySchema>;

export const repositoryDetailSchema = repositorySummarySchema.extend({
  /**
   * Why a target branch change can't be requested now (G-11): `open_pull_request`, `run_in_progress` (a coding or
   * release run, or its queued job), `updating` (status provisioning), `link_failed` (a failed linked repository).
   * Null when it can (GitHub repositories only; always null for local ones, which have no target changes).
   */
  targetChangeBlockedReason: z.enum(TARGET_CHANGE_BLOCKED_REASONS).nullable(),
  /** The branches of this page's pull requests. */
  branches: z.array(repositoryBranchSchema),
  pullRequests: z.array(pullRequestSummarySchema),
  nextCursor: z.uuid().nullable(),
});
export type RepositoryDetail = z.infer<typeof repositoryDetailSchema>;

/** One sandbox step's result on one head. The log is downloaded from GET /check-runs/:id/log (never rendered inline). */
export const checkRunSchema = z.object({
  id: z.uuid(),
  step: z.enum(CHECK_STEPS),
  status: z.enum(CHECK_RUN_STATUSES),
  headSha: shaSchema,
  durationMs: z.number().int().nonnegative(),
  /** Null when the step did not exit on its own (timed out, killed, or the sandbox failed). */
  exitCode: z.number().int().nullable(),
  /** Short orchestrator-written description (no log content). */
  summary: z.string(),
  /** Why it ran: the first commit, the corrected commit, the head rebased on main, a remediation round, a resume. */
  trigger: z.enum(CHECK_RUN_TRIGGERS),
  /**
   * The time this step was actually given: the configured step limit, or less when the run's deadline was nearer.
   * Use it to explain a `timed_out` step; use `stepLimitSeconds` for "each step may run for at most …". Null for the
   * orchestrator-run `secrets` step and `skipped` steps (Phase 5).
   */
  timeoutSeconds: z.number().int().positive().nullable(),
  /** The worker's configured step limit (WORKER_SANDBOX_STEP_TIMEOUT_SECONDS) when the step ran; null as above. */
  stepLimitSeconds: z.number().int().positive().nullable(),
  logSizeBytes: z.number().int().nonnegative(),
  /** True when the stored log was capped (head and tail kept, a marker in between). */
  logTruncated: z.boolean(),
  createdAt: isoDateTimeSchema,
});
export type CheckRun = z.infer<typeof checkRunSchema>;

/** One gate of a pull request (Phase 5, REQ-28), in QUALITY_GATES order. */
export const gateSchema = z.object({
  gate: z.enum(QUALITY_GATES),
  /** False when the policy snapshot turned it off, or it does not apply (template v1 lint, docs-only reviews). */
  required: z.boolean(),
  status: z.enum(GATE_STATUSES),
  /** Reviews: the round of the review that counts; null for check steps. */
  round: z.number().int().nonnegative().nullable(),
  checkRunId: z.uuid().nullable(),
  reviewId: z.uuid().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  skipReason: z.enum(GATE_SKIP_REASONS).nullable(),
});
export type Gate = z.infer<typeof gateSchema>;

export interface GateCheckRunInput {
  id: string;
  step: CheckStep;
  status: CheckRunStatus;
  headSha: string;
  durationMs: number;
  createdAt: string | Date;
}

export interface GateReviewInput {
  id: string;
  kind: ReviewKind;
  round: number;
  headSha: string;
  verdict: ReviewVerdict;
  skipReason: ReviewSkipReason | null;
  createdAt: string | Date;
}

export interface DeriveGateInput {
  /** The pull request's policy snapshot (PullRequest.gatePolicy). */
  policy: QualityPolicy;
  /** The template version of a created repository; null for a linked one (ADR 0018: `checkCapabilities` decides). */
  templateVersion: number | null;
  /** Linked repositories: the optional steps their package.json has scripts for (null: none detected yet). */
  checkCapabilities?: { lint: boolean } | null;
  /** The current head (after a rebase at merge, the rebased one). */
  headSha: string;
  /** The agent-authored head the audit, the secret scan and the reviews ran on; null falls back to `headSha`. */
  reviewedHeadSha: string | null;
  checkRuns: readonly GateCheckRunInput[];
  reviews: readonly GateReviewInput[];
  /** Open blocking defects of the pull request that are not audit defects (audit blocks through its gate). */
  blockingOpenCount: number;
  /** The `pullRequest.headSha` of an approved `quality_gate` approval of this pull request, if any. */
  approvedQualityGateHeadSha: string | null;
  /** Every changed path is documentation: reviews are skipped. */
  docsOnly: boolean;
}

export interface DerivedGate {
  gates: Gate[];
  mergeReady: boolean;
  blockingOpenCount: number;
}

const SANDBOX_GATES: readonly CheckStep[] = SANDBOX_STEPS;

/** Why the repository cannot lint: template v1 (created) or no `lint` script (linked, ADR 0018); null when it can. */
function lintUnsupported(input: Pick<DeriveGateInput, 'templateVersion' | 'checkCapabilities'>): GateSkipReason | null {
  if (input.templateVersion === null) return input.checkCapabilities?.lint ? null : 'script_missing';
  return input.templateVersion < 2 ? 'template_v1' : null;
}

function latestBy<T extends { id: string; createdAt: string | Date }>(items: readonly T[], rank: (item: T) => number = () => 0): T | undefined {
  let best: T | undefined;
  let bestKey = '';
  for (const item of items) {
    const key = `${String(rank(item)).padStart(6, '0')}|${new Date(item.createdAt).toISOString()}|${item.id}`;
    if (!best || key > bestKey) {
      best = item;
      bestKey = key;
    }
  }
  return best;
}

/**
 * The single source of merge-readiness (REQ-28, ADR 0012), used by the local merge's compare-and-swap guard, the
 * GitHub status and the API. Sandbox gates count on `headSha`; the audit, the secret scan and the reviews on
 * `reviewedHeadSha` (a rebase at merge reruns only the sandbox steps). Merge-ready: every required gate passed and no
 * open blocking defect, or an approved quality gate names the reviewed head and every required sandbox gate passed.
 */
export function deriveGate(input: DeriveGateInput): DerivedGate {
  const reviewed = input.reviewedHeadSha ?? input.headSha;
  const gates: Gate[] = QUALITY_GATES.map((gate): Gate => {
    const base = { gate, round: null, checkRunId: null, reviewId: null, durationMs: null } as const;
    if (gate === 'security_review' || gate === 'qa_review') {
      const enabled = gate === 'security_review' ? input.policy.securityReview : input.policy.qaReview;
      const skip: GateSkipReason | null = !enabled ? 'policy_off' : input.docsOnly ? 'docs_only' : null;
      if (skip) return { ...base, required: false, status: 'skipped', skipReason: skip };
      const kind = gate === 'security_review' ? 'security' : 'qa';
      const review = latestBy(
        input.reviews.filter((r) => r.kind === kind && r.headSha === reviewed),
        (r) => r.round,
      );
      if (!review) return { ...base, required: true, status: 'pending', skipReason: null };
      const status: GateStatus = review.verdict === 'skipped' ? 'skipped' : review.verdict;
      return { ...base, required: true, status, round: review.round, reviewId: review.id, skipReason: review.skipReason };
    }
    const step = gate as CheckStep;
    const skip: GateSkipReason | null =
      step === 'lint' ? (!input.policy.lint ? 'policy_off' : lintUnsupported(input)) : step === 'audit' && !input.policy.audit ? 'policy_off' : null;
    const head = SANDBOX_GATES.includes(step) ? input.headSha : reviewed;
    const run = latestBy(input.checkRuns.filter((c) => c.step === step && c.headSha === head));
    if (skip) return { ...base, required: false, status: 'skipped', skipReason: skip, checkRunId: run?.id ?? null };
    if (!run) return { ...base, required: true, status: 'pending', skipReason: null };
    return { ...base, required: true, status: run.status, checkRunId: run.id, durationMs: run.durationMs, skipReason: null };
  });
  const required = gates.filter((g) => g.required);
  const allPassed = required.every((g) => g.status === 'passed');
  const sandboxPassed = required.filter((g) => SANDBOX_GATES.includes(g.gate as CheckStep)).every((g) => g.status === 'passed');
  const accepted = input.approvedQualityGateHeadSha !== null && input.approvedQualityGateHeadSha === reviewed;
  return {
    gates,
    mergeReady: (allPassed && input.blockingOpenCount === 0) || (accepted && sandboxPassed),
    blockingOpenCount: input.blockingOpenCount,
  };
}

export const defectCountsSchema = z.object({
  open: z.number().int().nonnegative(),
  blockingOpen: z.number().int().nonnegative(),
  /** Open defects by severity. */
  openBySeverity: z.object(Object.fromEntries(SEVERITIES.map((s) => [s, z.number().int().nonnegative()])) as Record<(typeof SEVERITIES)[number], z.ZodNumber>),
  /** Open blocking defects by severity. */
  blockingOpenBySeverity: z.object(
    Object.fromEntries(SEVERITIES.map((s) => [s, z.number().int().nonnegative()])) as Record<(typeof SEVERITIES)[number], z.ZodNumber>,
  ),
});
export type DefectCounts = z.infer<typeof defectCountsSchema>;

/** GET /pull-requests/:id. */
export const pullRequestDetailSchema = pullRequestSummarySchema.extend({
  repository: z.object({
    id: z.uuid(),
    name: z.string(),
    provider: z.enum(REPOSITORY_PROVIDERS),
    origin: z.enum(REPOSITORY_ORIGINS),
    defaultBranch: z.string(),
    targetBranch: z.string(),
    externalUrl: externalUrlSchema.nullable(),
  }),
  /** The branch it targets ("into <baseBranch>"), recorded at open; the repository's target branch for older ones (REQ-40). */
  baseBranch: z.string(),
  project: z.object({ id: z.uuid(), name: z.string(), status: z.enum(PROJECT_STATUSES) }),
  runId: z.uuid(),
  /** The task's attempt limit, for "attempt n of max". */
  maxAttempts: z.number().int().positive(),
  /** The task's requirement and story ids. */
  traceIds: z.array(z.string()),
  /** The agent that wrote the change. */
  agent: z.object({ id: z.uuid(), name: z.string(), role: z.enum(AGENT_ROLES) }),
  /** The tasks the task depends on (they must be merged first). */
  dependencies: z.array(z.object({ id: z.uuid(), title: z.string(), status: z.enum(TASK_STATUSES), assigneeRole: z.enum(AGENT_ROLES) })),
  /** The task's other pull requests (other attempts), newest first. */
  otherAttempts: z.array(z.object({ id: z.uuid(), number: z.number().int().positive(), status: z.enum(PULL_REQUEST_STATUSES), attempt: z.number().int().positive() })),
  /** The `code_change` artifact, once merged. */
  codeChangeArtifactId: z.uuid().nullable(),
  /** That artifact's version (per task). */
  codeChangeArtifactVersion: z.number().int().positive().nullable(),
  /** The worker's configured step limit, from the latest check run (null before any check ran). */
  stepTimeoutSeconds: z.number().int().positive().nullable(),
  /** The default-branch commit the head was based on when last checked. */
  baseSha: shaSchema,
  /** The pull request body: task, trace ids, the agent's summary and check results. Plain text, at most 16 KB. */
  body: z.string(),
  /** The agent's structured summary (model-authored: render as text with the AI caveat). */
  codeChange: engineerCodeChangeOutputSchema,
  /** Per changed file, computed by the orchestrator from the diff against the default branch. */
  diffStats: diffStatsSchema,
  /** Every check run, oldest first (reruns after a rebase have a new headSha). */
  checkRuns: z.array(checkRunSchema),
  // ---- Phase 5 (REQ-61) ----
  /** True for a pull request opened before Phase 5 (no policy snapshot): `gates` is empty, show the Phase 4 checks. */
  prePhase5: z.boolean(),
  /** The eight gates in QUALITY_GATES order (empty when prePhase5). */
  gates: z.array(gateSchema),
  mergeReady: z.boolean(),
  /** Every review row, oldest first (no documents: GET /reviews/:id). */
  reviews: z.array(pullRequestReviewSchema),
  defectCounts: defectCountsSchema,
  /** The policy snapshot taken when its run started; null before Phase 5. */
  gatePolicy: qualityPolicySchema.nullable(),
  remediationRounds: z.number().int().nonnegative(),
  /** The agent-authored head the scans and reviews ran on (a rebase at merge keeps it). */
  reviewedHeadSha: shaSchema.nullable(),
  /** Transport-reported cost of this attempt: the coding run's calls, and its review runs' calls. */
  cost: z.object({ codingUsd: z.string().regex(/^\d+\.\d{6}$/), reviewUsd: z.string().regex(/^\d+\.\d{6}$/) }),
  /** The pending `quality_gate` approval of this pull request, if any. */
  pendingApprovalId: z.uuid().nullable(),
  /** An approved `quality_gate` approval of this pull request: who accepted, when, and how many blocking defects. */
  acceptedGate: z.object({ approvalId: z.uuid(), by: z.object({ id: z.uuid(), name: z.string() }).nullable(), at: isoDateTimeSchema, defectCount: z.number().int().nonnegative() }).nullable(),
  /** The task's acceptance criteria (model text), 1-based in the QA review. */
  acceptanceCriteria: z.array(z.string()),
  /** The project's latest `test_plan` artifact the task's run was given (null when none). */
  testPlanArtifactId: z.uuid().nullable(),
});
export type PullRequestDetail = z.infer<typeof pullRequestDetailSchema>;

/** GET /check-runs/:id/log: `text/plain; charset=utf-8`, `nosniff`, attachment with this server-built name. */
export const CHECK_LOG_CONTENT_TYPE = 'text/plain; charset=utf-8';
export function checkLogFilename(input: { pullRequestNumber: number; step: CheckStep; checkRunId: string }): string {
  return `pr-${input.pullRequestNumber}-${input.step}-${input.checkRunId.slice(0, 8)}.log`;
}

/** Phase 6 (REQ-109): a release check run's log name, `release-<version>-rc<n>-<step>-<id>.log`. */
export function releaseCheckLogFilename(input: { version: string; candidate: number; step: CheckStep; checkRunId: string }): string {
  return `release-${input.version}-rc${input.candidate}-${input.step}-${input.checkRunId.slice(0, 8)}.log`;
}

/** The latest pull request of an engineering task, shown on the project detail (A-9: derived, not stored on the task). */
export const taskPullRequestSchema = z.object({
  id: z.uuid(),
  repositoryId: z.uuid(),
  number: z.number().int().positive(),
  branch: z.string(),
  status: z.enum(PULL_REQUEST_STATUSES),
  closedReason: z.enum(PULL_REQUEST_CLOSED_REASONS).nullable(),
  mergeState: z.enum(MERGE_STATES),
  checkSummary: checkSummarySchema,
  externalUrl: externalUrlSchema.nullable(),
  mergedAt: isoDateTimeSchema.nullable(),
  /** Phase 5: the quality gate in one word (`not_applicable` before Phase 5). */
  gateState: z.enum(TASK_GATE_STATES),
  /** Phase 5: open defects of this pull request. */
  openDefectCount: z.number().int().nonnegative(),
  /** ADR 0018 (C-27): the branch it targets (recorded at open; the repository's target branch for older pull requests). */
  baseBranch: z.string(),
});
export type TaskPullRequest = z.infer<typeof taskPullRequestSchema>;

/** An earlier pull request of a task (id, number and status only). */
export const taskPullRequestRefSchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  status: z.enum(PULL_REQUEST_STATUSES),
  mergeState: z.enum(MERGE_STATES),
});
export type TaskPullRequestRef = z.infer<typeof taskPullRequestRefSchema>;

/** A board card's pull request (GET /tasks). */
export const boardPullRequestSchema = z.object({
  id: z.uuid(),
  number: z.number().int().positive(),
  mergeState: z.enum(MERGE_STATES),
  /** ADR 0018 (C-27): the branch it targets (recorded at open; the repository's target branch for older pull requests). */
  baseBranch: z.string(),
});
export type BoardPullRequest = z.infer<typeof boardPullRequestSchema>;

/** Default attempt limit, re-exported for clients rendering "attempt n of max" without a task row. */
export const PULL_REQUEST_DEFAULT_MAX_ATTEMPTS = TASK_MAX_ATTEMPTS;
