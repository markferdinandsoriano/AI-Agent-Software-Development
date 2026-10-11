import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import {
  CHECK_RUN_TRIGGERS,
  CHECK_RUN_STATUSES,
  CHECK_STEPS,
  MERGE_STATES,
  type PullRequestStatus,
  RUN_FAILURE_DETAILS,
  TASK_MAX_ATTEMPTS,
  type CheckRunStatus,
  type CheckStep,
  PROJECT_STATUSES,
  PULL_REQUEST_CLOSED_REASONS,
  PULL_REQUEST_STATUSES,
  REPOSITORY_PROVIDERS,
  REPOSITORY_STATUSES,
  TASK_STATUSES,
} from '../orchestration.ts';
import { engineerCodeChangeOutputSchema } from './agent-outputs.ts';
import { isoDateTimeSchema, paginationQuerySchema } from './common.ts';
import { diffStatsSchema } from './diff-stats.ts';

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
  name: z.string(),
  defaultBranch: z.string(),
  /** `provisioning` while the first coding run creates it; `failed` when that failed (the run is retried). */
  status: z.enum(REPOSITORY_STATUSES),
  /** The repository on GitHub; null for the local provider. */
  externalUrl: externalUrlSchema.nullable(),
  /** Version of the project template the repository started from. */
  templateVersion: z.number().int().positive(),
  pullRequestCounts: pullRequestCountsSchema,
  /** The default branch's current commit as last recorded by the orchestrator (null before provisioning finished). */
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
 * (failed, timed_out, error), `passed` when all three passed.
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
): CheckSummary {
  const latest = new Map<CheckStep, { status: CheckRunStatus; key: string }>();
  for (const run of runs) {
    const key = `${new Date(run.createdAt).toISOString()}|${run.id}`;
    const seen = latest.get(run.step);
    if (!seen || key > seen.key) latest.set(run.step, { status: run.status, key });
  }
  const steps = CHECK_STEPS.map((step) => ({ step, status: latest.get(step)?.status ?? null }));
  const state: CheckSummaryState = steps.some((s) => s.status !== null && s.status !== 'passed')
    ? 'failed'
    : steps.every((s) => s.status === 'passed')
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
  /** Why it ran: the first commit, the corrected commit, or the head rebased on main. */
  trigger: z.enum(CHECK_RUN_TRIGGERS),
  /**
   * The time this step was actually given: the configured step limit, or less when the run's deadline was nearer.
   * Use it to explain a `timed_out` step; use `stepLimitSeconds` for "each step may run for at most …".
   */
  timeoutSeconds: z.number().int().positive(),
  /** The worker's configured step limit (WORKER_SANDBOX_STEP_TIMEOUT_SECONDS) when the step ran. */
  stepLimitSeconds: z.number().int().positive(),
  logSizeBytes: z.number().int().nonnegative(),
  /** True when the stored log was capped (head and tail kept, a marker in between). */
  logTruncated: z.boolean(),
  createdAt: isoDateTimeSchema,
});
export type CheckRun = z.infer<typeof checkRunSchema>;

/** GET /pull-requests/:id. */
export const pullRequestDetailSchema = pullRequestSummarySchema.extend({
  repository: z.object({
    id: z.uuid(),
    name: z.string(),
    provider: z.enum(REPOSITORY_PROVIDERS),
    defaultBranch: z.string(),
    externalUrl: externalUrlSchema.nullable(),
  }),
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
});
export type PullRequestDetail = z.infer<typeof pullRequestDetailSchema>;

/** GET /check-runs/:id/log: `text/plain; charset=utf-8`, `nosniff`, attachment with this server-built name. */
export const CHECK_LOG_CONTENT_TYPE = 'text/plain; charset=utf-8';
export function checkLogFilename(input: { pullRequestNumber: number; step: CheckStep; checkRunId: string }): string {
  return `pr-${input.pullRequestNumber}-${input.step}-${input.checkRunId.slice(0, 8)}.log`;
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
export const boardPullRequestSchema = z.object({ id: z.uuid(), number: z.number().int().positive(), mergeState: z.enum(MERGE_STATES) });
export type BoardPullRequest = z.infer<typeof boardPullRequestSchema>;

/** Default attempt limit, re-exported for clients rendering "attempt n of max" without a task row. */
export const PULL_REQUEST_DEFAULT_MAX_ATTEMPTS = TASK_MAX_ATTEMPTS;
