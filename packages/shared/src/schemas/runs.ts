import { z } from 'zod';
import { AGENT_EVENT_TYPES, MODEL_TRANSPORTS, RUN_FAILURE_CATEGORIES, RUN_STATUSES } from '../orchestration.ts';
import { isoDateTimeSchema, paginationQuerySchema, repeatableQueryParam } from './common.ts';
import { MODEL_PROVIDERS } from '../agents.ts';
import { engineeringRunFieldsSchema, projectAgentRefSchema, storageFailureSchema, usdCostSchema } from './projects.ts';
import { runDeferralSchema } from './waiting.ts';

/** GET /runs (Agent Activity). `status=running` lists what is running now. */
export const runListQuerySchema = paginationQuerySchema.extend({
  agentId: z.uuid().optional(),
  projectId: z.uuid().optional(),
  status: repeatableQueryParam(z.enum(RUN_STATUSES)).optional(),
});
export type RunListQuery = z.infer<typeof runListQuerySchema>;

export const activityRunSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  projectName: z.string(),
  taskId: z.uuid(),
  taskTitle: z.string(),
  agent: projectAgentRefSchema,
  attempt: z.number().int().positive(),
  /** The task's current maximum, for "attempt n of max". */
  maxAttempts: z.number().int().positive(),
  status: z.enum(RUN_STATUSES),
  /** Phase 7: the provider of the configuration the run used. */
  provider: z.enum(MODEL_PROVIDERS),
  model: z.string(),
  /** `fake` marks test-transport runs whose costs are not real. */
  transport: z.enum(MODEL_TRANSPORTS),
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  /**
   * API-equivalent cost of completed calls as the transport reported it; null when no call reported one (no call, or
   * Codex); `costPartial` when some did and others didn't. A call stopped mid-flight has no known cost.
   */
  costUsd: usdCostSchema.nullable(),
  costPartial: z.boolean(),
  failureCategory: z.enum(RUN_FAILURE_CATEGORIES).nullable(),
  /** User-safe; never contains model CLI stderr. */
  failureMessage: z.string().nullable(),
  storageFailure: storageFailureSchema,
  /** True when a call was stopped mid-flight: its cost is unknown and not included in `costUsd` (A-3). */
  costUnknown: z.boolean(),
  /** Phase 7: set on `deferred` runs (what the run waits for); null otherwise. */
  deferral: runDeferralSchema.nullable(),
  createdAt: isoDateTimeSchema,
}).extend(engineeringRunFieldsSchema.shape);
export type ActivityRun = z.infer<typeof activityRunSchema>;

/** Newest first. */
export const runListResponseSchema = z.object({ items: z.array(activityRunSchema), nextCursor: z.uuid().nullable() });
export type RunListResponse = z.infer<typeof runListResponseSchema>;

/** At most this many events per run are returned (oldest first). */
export const RUN_EVENTS_LIMIT = 200;

/**
 * The only payload keys GET /runs/:id/events returns; everything else (prompt and output previews, hashes,
 * transport diagnostics such as `error.detail` / stderr) is dropped. `error` keeps only `category` and `message`
 * (user-safe). Validation `issues` quote model output, so only `issueCount` (their number) is returned. All values
 * are numbers, short strings, booleans, or small objects (`usage`).
 */
export const RUN_EVENT_PREVIEW_FIELDS = [
  'attempt',
  'jobAttempt',
  'agentConfigVersionId',
  'callIndex',
  'transport',
  'model',
  /** Phase 7: the provider of the call or run. */
  'provider',
  'timeoutMs',
  'usage',
  'costUsd',
  'costUnknown',
  'stopReason',
  'durationMs',
  'error',
  'schemaId',
  'issueCount',
  'phase',
  'scope',
  'reason',
  'runTokens',
  'maxTokensPerRun',
  /** budget.blocked phase 'pre' with reason max_tokens_per_run: the prompt-size estimate (P1). */
  'estimatedTokens',
  'status',
  'outcome',
  'failureCategory',
  'accepted',
  'retry',
  'late',
  'leaseExpired',
  'cancelledByOwner',
  // artifact.created
  'artifactId',
  'kind',
  'version',
  'sizeBytes',
  'sha256',
  // Phase 4 engineering runs: workspace.prepared, diff.rejected, commit.created, check.finished, pr.opened,
  // merge.finished, merge.conflict (ids, shas, counts and reason codes only; `reasons[].path` is agent-chosen text).
  'baseSha',
  'sha',
  'fileCount',
  'reasons',
  'second',
  'step',
  'exitCode',
  'trigger',
  'checkRunId',
  'pullRequestId',
  'number',
  'mergedSha',
  'alreadyMerged',
  // ADR 0020: the target branch of workspace.prepared, merge.finished and merge.conflict (absent in older events).
  'baseBranch',
  // model.result of a coding call: how many tool uses the CLI refused (outside the workspace) and which tools.
  'permissionDenials',
  'permissionDeniedTools',
  // Phase 5: secrets.scanned, audit.finished, review.started, review.finished, defects.recorded, remediation.started,
  // gate.decided (ids, counts, statuses and codes only; never a secret value or finding text).
  'round',
  'purpose',
  'reviewRunId',
  'reviewId',
  'verdict',
  'counts',
  'hits',
  'blockingHits',
  'cached',
  'stale',
  'advisoryCount',
  'blockingAdvisoryCount',
  'defectCount',
  'fixedCount',
  'approvalId',
  'stoppedBecause',
  'mergeReady',
  'gate',
  // Phase 6 release runs: release.*, deployment.* (ids, versions, shas, statuses and counts only).
  'releaseId',
  'candidate',
  'tag',
  'commitSha',
  'entryCount',
  'fixRound',
  'taskCount',
  'imageId',
  'deploymentId',
  'environmentId',
  'environment',
  'action',
  'failureDetail',
  'checkCount',
  // Phase 7: run.deferred and the rate-limit signal on model.result (provider, window, reset; never account data).
  'window',
  'resetsAt',
  'runAfter',
  'rateLimited',
  'limitType',
] as const;

/**
 * One AgentEvent with its payload reduced to RUN_EVENT_PREVIEW_FIELDS. A `model.result` with `costUnknown: true` is
 * a call stopped mid-flight whose cost was never reported.
 */
export const runEventSchema = z.object({
  id: z.uuid(),
  type: z.enum(AGENT_EVENT_TYPES),
  payload: z.record(z.string(), z.unknown()),
  createdAt: isoDateTimeSchema,
});
export type RunEvent = z.infer<typeof runEventSchema>;

export const runEventListResponseSchema = z.object({
  runId: z.uuid(),
  items: z.array(runEventSchema),
  /** True when the run has more than RUN_EVENTS_LIMIT events (the first ones are returned). */
  truncated: z.boolean(),
});
export type RunEventListResponse = z.infer<typeof runEventListResponseSchema>;
