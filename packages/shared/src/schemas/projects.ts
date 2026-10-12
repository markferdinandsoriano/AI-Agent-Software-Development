import { z } from 'zod';
import { AGENT_ROLES, MODEL_PROVIDERS } from '../agents.ts';
import {
  CHECK_STEPS,
  GUARDRAIL_REASON_CODES,
  MODEL_TRANSPORTS,
  RUN_FAILURE_DETAILS,
  PROJECT_PAUSED_REASONS,
  PROJECT_STATUSES,
  REPOSITORY_PROVIDERS,
  REPOSITORY_STATUSES,
  REPOSITORY_ORIGINS,
  GITHUB_PERMISSIONS,
  INCOMPATIBLE_REASONS,
  RUN_FAILURE_REASONS,
  RUN_FAILURE_CATEGORIES,
  RUN_PURPOSES,
  RUN_STATUSES,
  TASK_BLOCKED_REASONS,
  TASK_KINDS,
  TASK_STATUSES,
  ENVIRONMENT_NAMES,
  ENVIRONMENT_STATUSES,
  RELEASE_PHASES,
  RELEASE_STATUSES,
  RELEASE_VERDICTS,
} from '../orchestration.ts';
import { AGENT_OUTPUT_SCHEMA_IDS, ESTIMATES } from './agent-outputs.ts';
import { artifactRefSchema } from './artifact-ref.ts';
import { projectSourceSchema } from './project-source.ts';
import { approvalKindSchema, pendingApprovalSchema } from './approvals.ts';
import { githubStatusDetailSchema } from './github.ts';
import { taskPullRequestRefSchema, taskPullRequestSchema } from './repositories.ts';
import { runDeferralSchema, waitingForSchema } from './waiting.ts';
import {
  hasNoNullCharacters,
  isoDateTimeSchema,
  NULL_CHARACTER_MESSAGE,
  nameSchema,
  paginatedSchema,
} from './common.ts';

export const PROJECT_BRIEF_MAX_LENGTH = 20_000;
export const PROJECT_NAME_MAX_LENGTH = 120;

export const createProjectBodySchema = z.object({
  name: nameSchema(PROJECT_NAME_MAX_LENGTH),
  brief: z
    .string()
    .trim()
    .min(1, 'Required')
    .max(PROJECT_BRIEF_MAX_LENGTH, `Must be at most ${PROJECT_BRIEF_MAX_LENGTH} characters`)
    .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE }),
});
export type CreateProjectBody = z.infer<typeof createProjectBodySchema>;

/** USD amounts from cost records: a decimal string with exactly six places, e.g. "0.000312". */
export const usdCostSchema = z.string().regex(/^\d+\.\d{6}$/);

export const projectSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  status: z.enum(PROJECT_STATUSES),
  /**
   * API-equivalent cost of every call of the project (Phase 7: never a limit): the sum of the calls that reported one,
   * null when none did (Codex reports none). `totalCostPartial`: some calls reported a cost and others didn't.
   */
  totalCostUsd: usdCostSchema.nullable(),
  totalCostPartial: z.boolean(),
  /** Phase 7 (UX Q-2): input + output + cache read + cache write tokens of every call of the project. */
  totalTokens: z.number().int().nonnegative(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type ProjectSummary = z.infer<typeof projectSummarySchema>;

export const projectListResponseSchema = paginatedSchema(projectSummarySchema);

/** An agent as referenced from a task or run; archived agents stay referenced so history renders. */
export const projectAgentRefSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  role: z.enum(AGENT_ROLES),
  archived: z.boolean(),
  enabled: z.boolean(),
  /** True while the agent is suspended (a run went over its tokens-per-run limit; see the agent's suspendedReason). */
  suspended: z.boolean(),
});
export type ProjectAgentRef = z.infer<typeof projectAgentRefSchema>;

/**
 * Phase 6 (REQ-110): the release task's latest candidate and the project's environments; null for other tasks and before
 * the first cut.
 */
export const taskReleaseSchema = z.object({
  releaseId: z.uuid(),
  version: z.string(),
  candidate: z.number().int().positive(),
  tag: z.string(),
  status: z.enum(RELEASE_STATUSES),
  phase: z.enum(RELEASE_PHASES).nullable(),
  verdict: z.enum(RELEASE_VERDICTS).nullable(),
  fixRound: z.number().int().nonnegative(),
  environments: z.array(z.object({ id: z.uuid(), name: z.enum(ENVIRONMENT_NAMES), status: z.enum(ENVIRONMENT_STATUSES) })),
  /** Phase 7 (REQ-47): set while `phase` is `waiting_for_usage_window` and a reviewer's provider is still exhausted. */
  waitingFor: waitingForSchema.nullable(),
});
export type TaskRelease = z.infer<typeof taskReleaseSchema>;

export const projectTaskSchema = z.object({
  id: z.uuid(),
  /** Phase 6: `release` for the project's release task (its run is the release pipeline), else `work`. */
  kind: z.enum(TASK_KINDS),
  parentTaskId: z.uuid().nullable(),
  title: z.string(),
  objective: z.string(),
  acceptanceCriteria: z.array(z.string()),
  /** The role the task is for; `assignee` is null when no agent was assigned (non-runnable role, no eligible agent). */
  assigneeRole: z.enum(AGENT_ROLES),
  assignee: projectAgentRefSchema.nullable(),
  /** The agent whose output proposed this task (the CEO); null for the root task created from the brief. */
  createdByAgentId: z.uuid().nullable(),
  /** The CEO's delegation key for child tasks; null for the root task. */
  delegationKey: z.string().nullable(),
  dependsOnTaskIds: z.array(z.uuid()),
  status: z.enum(TASK_STATUSES),
  blockedReason: z.enum(TASK_BLOCKED_REASONS).nullable(),
  /**
   * Which output schema the task's output follows. Null for roles that are not runnable yet (their tasks are
   * blocked and never produce output).
   */
  outputSchemaId: z.enum(AGENT_OUTPUT_SCHEMA_IDS).nullable(),
  /**
   * True when the task succeeded with an accepted output. The output itself is not embedded (Phase 2B); fetch it
   * on demand from GET /projects/:id/tasks/:taskId/output.
   */
  hasOutput: z.boolean(),
  /** Artifacts this task produced, oldest version first (Phase 3 planning tasks). */
  artifacts: z.array(artifactRefSchema),
  /** Engineering tasks: the requirement and story ids it fulfils ("Traces to"; not a run trace id). Empty otherwise. */
  traceIds: z.array(z.string()),
  /** Engineering tasks: relative size proposed by the Eng Lead (null for the orchestrator-added `qa-test-plan`). */
  estimate: z.enum(ESTIMATES).nullable(),
  /** Phase 5: the parent task's role (ENGINEERING_LEAD for engineering tasks: the retry extension's rule); null for the root. */
  parentRole: z.enum(AGENT_ROLES).nullable(),
  /**
   * Coding tasks (FRONTEND, BACKEND; Phase 4): the latest pull request (branch, checks, merge state); null before one
   * is opened and for every other task.
   */
  latestPullRequest: taskPullRequestSchema.nullable(),
  /** Earlier pull requests of the task (closed attempts), newest first. */
  earlierPullRequests: z.array(taskPullRequestRefSchema),
  /** For `awaiting_approval` tasks: which approval they wait for. Null otherwise. */
  approvalKind: approvalKindSchema.nullable(),
  /** Phase 6: the release task's latest candidate; null otherwise. */
  release: taskReleaseSchema.nullable(),
  /**
   * Phase 7 (REQ-51): set while the task is `queued` and its assignee's current provider is exhausted (derived at read
   * time; null after the reset, for release tasks and for every other status). Shown to every member.
   */
  waitingFor: waitingForSchema.nullable(),
  /** Attempts spent (Phase 7: a deferred run spends none). */
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  finishedAt: isoDateTimeSchema.nullable(),
});
export type ProjectTask = z.infer<typeof projectTaskSchema>;

/**
 * For runs failed with `storage_error`: `input_integrity` (an input document was missing or failed its integrity
 * check; not retryable, no model call) or `write_failed` (the produced document could not be saved; retryable).
 * Null for every other run.
 */
export const STORAGE_FAILURES = ['input_integrity', 'write_failed'] as const;
export const storageFailureSchema = z.enum(STORAGE_FAILURES).nullable();
export type StorageFailure = z.infer<typeof storageFailureSchema>;

/** Phase 4 fields of a run (null or empty for runs that are not engineering runs). */
export const engineeringRunFieldsSchema = z.object({
  /** Why an engineering run failed, more precisely than `failureCategory` (Phase 4 UX §9). */
  failureDetail: z.enum(RUN_FAILURE_DETAILS).nullable(),
  /**
   * Diff guardrail reasons of the final rejection (`failureDetail` guardrail_rejected). Paths are agent-chosen text.
   * Phase 5 `secret_detected` adds `line` and `ruleId` (never a value).
   */
  guardrailReasons: z.array(
    z.object({ code: z.enum(GUARDRAIL_REASON_CODES), path: z.string().optional(), line: z.number().int().positive().optional(), ruleId: z.string().optional() }),
  ),
  /** The whole-run deadline the run was given. */
  runTimeoutSeconds: z.number().int().positive().nullable(),
  /** The check step whose failure ended the run (`checks_failed`, `check_infrastructure`); null otherwise. */
  failedStep: z.enum(CHECK_STEPS).nullable(),
  /** ADR 0020: a finer reason under `failureDetail` (`branch_exists` under provider_refused: a branch the run didn't create). */
  failureReason: z.enum(RUN_FAILURE_REASONS).nullable(),
  /** ADR 0020: `github_permission_missing` runs: the token permission GitHub refused. */
  failurePermission: z.enum(GITHUB_PERMISSIONS).nullable(),
  /** ADR 0020: `link_incompatible` runs: the compatibility rule the linked repository failed; null otherwise. */
  incompatibleReason: z.enum(INCOMPATIBLE_REASONS).nullable().optional(),
  /** ADR 0020: `github_connection_invalid` runs: why the connection was invalid (connection `statusDetail`); null otherwise. */
  connectionStatusDetail: githubStatusDetailSchema.nullable().optional(),
  /** Phase 5 (ADR 0013): `task` for a top-level run, `security_review` or `qa_review` for a nested review run. */
  purpose: z.enum(RUN_PURPOSES),
  /** The coding run a review run belongs to; null for top-level runs. */
  parentRunId: z.uuid().nullable(),
  /** Review runs: 0 for the first review, n after remediation round n. 0 for top-level runs. */
  round: z.number().int().nonnegative(),
  /** `needs_input` runs: the `quality_gate` approval waiting for a decision (pending or decided); null otherwise. */
  qualityGateApprovalId: z.uuid().nullable(),
});
export type EngineeringRunFields = z.infer<typeof engineeringRunFieldsSchema>;

export const projectRunSchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  agent: projectAgentRefSchema,
  agentConfigVersionId: z.uuid(),
  configVersion: z.number().int().positive(),
  /** Phase 7: the provider of the configuration the run used (`anthropic` for runs before Phase 7). */
  provider: z.enum(MODEL_PROVIDERS),
  model: z.string(),
  /** How the model was reached; `fake` marks test-transport runs whose costs are not real. */
  transport: z.enum(MODEL_TRANSPORTS),
  attempt: z.number().int().positive(),
  status: z.enum(RUN_STATUSES),
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  /**
   * API-equivalent cost of the run's completed calls: null when no call reported one (no call, or Codex);
   * `costPartial` when some did and others didn't.
   */
  costUsd: usdCostSchema.nullable(),
  costPartial: z.boolean(),
  failureCategory: z.enum(RUN_FAILURE_CATEGORIES).nullable(),
  /** User-safe; never contains model CLI stderr. */
  failureMessage: z.string().nullable(),
  storageFailure: storageFailureSchema,
  retryable: z.boolean().nullable(),
  /** Phase 7: set on `deferred` runs (what the run waits for); null otherwise. */
  deferral: runDeferralSchema.nullable(),
  /** True when a model call was stopped mid-flight (cancel or shutdown): its cost is unknown and not included (A-3). */
  costUnknown: z.boolean(),
  createdAt: isoDateTimeSchema,
  /** Phase 5: the review runs nested in this run and their recorded cost (the project's `runs` are top-level only). */
  reviewRunCount: z.number().int().nonnegative(),
  reviewCostUsd: usdCostSchema,
}).extend(engineeringRunFieldsSchema.shape);
export type ProjectRun = z.infer<typeof projectRunSchema>;

/** Totals cover every run of the project, review runs included (Phase 5); `runCount` counts top-level runs. */
export const projectTotalsSchema = z.object({
  runCount: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  /** API-equivalent cost (see projectSummarySchema.totalCostUsd); null when no call reported one. */
  costUsd: usdCostSchema.nullable(),
  costPartial: z.boolean(),
});
export type ProjectTotals = z.infer<typeof projectTotalsSchema>;

export const projectDetailSchema = projectSummarySchema.extend({
  brief: z.string(),
  createdBy: z.object({ id: z.uuid(), name: z.string() }),
  completedAt: isoDateTimeSchema.nullable(),
  /** When the project was paused (null once resumed). */
  pausedAt: isoDateTimeSchema.nullable(),
  /** Who paused it; null when not paused or when the orchestrator paused it (legacy pausedReason org_budget_exceeded). */
  pausedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  pausedReason: z.enum(PROJECT_PAUSED_REASONS).nullable(),
  cancelledAt: isoDateTimeSchema.nullable(),
  cancelledBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** The oldest pending approval for this project (project plan, technical plan or quality gate), if any (link to /approvals). */
  pendingApprovalId: z.uuid().nullable(),
  /** The pending approval with its payload (project plan or technical plan), if any. */
  pendingApproval: pendingApprovalSchema.nullable(),
  /** The project's repository id (Phase 4), once the first coding run created it. */
  repositoryId: z.uuid().nullable(),
  /** The project's repository (Phase 4), once the first coding run created it. */
  repository: z
    .object({
      id: z.uuid(),
      name: z.string(),
      provider: z.enum(REPOSITORY_PROVIDERS),
      status: z.enum(REPOSITORY_STATUSES),
      /** ADR 0020. */
      origin: z.enum(REPOSITORY_ORIGINS),
      targetBranch: z.string(),
      githubOwner: z.string().nullable(),
    })
    .nullable(),
  /**
   * ADR 0020 (REQ-39): an Owner or Admin may link a GitHub repository to this project now (active or paused, no
   * repository, no coding or release run yet). The web shows the link entry point to Owners and Admins only.
   */
  linkable: z.boolean(),
  /** Phase 6: the release task, once it exists (null for projects without one: POST /projects/:id/releases). */
  releaseTaskId: z.uuid().nullable(),
  /** ADR 0019: where an imported project's tickets came from (REQ-31); null for hand-written projects. */
  source: projectSourceSchema.nullable(),
  /** Root task first, then children in creation order. */
  tasks: z.array(projectTaskSchema),
  /** Top-level runs (one per attempt), oldest first; review runs are counted on their coding run (Phase 5). */
  runs: z.array(projectRunSchema),
  totals: projectTotalsSchema,
});
export type ProjectDetail = z.infer<typeof projectDetailSchema>;

export const projectTaskParamsSchema = z.object({ id: z.uuid(), taskId: z.uuid() });

/** GET /projects/:id/tasks/:taskId/output — the accepted output; 404 when the task has none. */
export const taskOutputResponseSchema = z.object({
  taskId: z.uuid(),
  /** Parse `output` with `parseAgentOutput(outputSchemaId, output)` (requirements may be v1 or v2). */
  outputSchemaId: z.enum(AGENT_OUTPUT_SCHEMA_IDS),
  output: z.unknown(),
});
export type TaskOutputResponse = z.infer<typeof taskOutputResponseSchema>;
