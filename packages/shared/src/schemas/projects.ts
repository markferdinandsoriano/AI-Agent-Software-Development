import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import {
  MODEL_TRANSPORTS,
  PROJECT_PAUSED_REASONS,
  PROJECT_STATUSES,
  RUN_FAILURE_CATEGORIES,
  RUN_STATUSES,
  TASK_BLOCKED_REASONS,
  TASK_STATUSES,
} from '../orchestration.ts';
import { AGENT_OUTPUT_SCHEMA_IDS, ESTIMATES } from './agent-outputs.ts';
import { artifactRefSchema } from './artifact-ref.ts';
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
  totalCostUsd: usdCostSchema,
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
  /** True while budget enforcement has the agent suspended (see the agent's suspendedReason). */
  suspended: z.boolean(),
});
export type ProjectAgentRef = z.infer<typeof projectAgentRefSchema>;

export const projectTaskSchema = z.object({
  id: z.uuid(),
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
  /** Engineering tasks: relative size proposed by the Eng Lead. */
  estimate: z.enum(ESTIMATES).nullable(),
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

export const projectRunSchema = z.object({
  id: z.uuid(),
  taskId: z.uuid(),
  agent: projectAgentRefSchema,
  agentConfigVersionId: z.uuid(),
  configVersion: z.number().int().positive(),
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
  costUsd: usdCostSchema,
  failureCategory: z.enum(RUN_FAILURE_CATEGORIES).nullable(),
  /** User-safe; never contains model CLI stderr. */
  failureMessage: z.string().nullable(),
  storageFailure: storageFailureSchema,
  retryable: z.boolean().nullable(),
  /** True when a model call was stopped mid-flight (cancel or shutdown): its cost is unknown and not included (A-3). */
  costUnknown: z.boolean(),
  createdAt: isoDateTimeSchema,
});
export type ProjectRun = z.infer<typeof projectRunSchema>;

export const projectTotalsSchema = z.object({
  runCount: z.number().int().nonnegative(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  costUsd: usdCostSchema,
});
export type ProjectTotals = z.infer<typeof projectTotalsSchema>;

export const projectDetailSchema = projectSummarySchema.extend({
  brief: z.string(),
  createdBy: z.object({ id: z.uuid(), name: z.string() }),
  completedAt: isoDateTimeSchema.nullable(),
  /** When the project was paused (null once resumed). */
  pausedAt: isoDateTimeSchema.nullable(),
  /** Who paused it; null when not paused or when the orchestrator paused it (pausedReason org_budget_exceeded). */
  pausedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  pausedReason: z.enum(PROJECT_PAUSED_REASONS).nullable(),
  cancelledAt: isoDateTimeSchema.nullable(),
  cancelledBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** The pending plan approval for this project, if any (link to /approvals). */
  pendingApprovalId: z.uuid().nullable(),
  /** Root task first, then children in creation order. */
  tasks: z.array(projectTaskSchema),
  /** Oldest first. */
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
