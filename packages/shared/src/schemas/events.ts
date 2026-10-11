import { z } from 'zod';
import { isoDateTimeSchema } from './common.ts';

/**
 * Live updates (ADR 0008): GET /api/v1/events/stream is a text/event-stream. Each frame is
 * `id: <n>`, `event: <type>`, `data: <LiveEvent JSON>`. Payloads hold ids and statuses only: pages refetch what
 * they show. There is no replay; on (re)connect and on `resync`, refetch everything shown.
 */
export const LIVE_EVENT_TYPES = [
  'project.status',
  'task.status',
  'run.status',
  'run.cost',
  'approval.status',
  'agent.status',
  'budget.org_limit',
  /** Phase 3: an artifact row was inserted (ids only; refetch the artifact list or detail). */
  'artifact.created',
  /** Phase 4: a repository was created or changed status (provisioning, ready, failed). */
  'repository.status',
  /** Phase 4: a pull request was opened or changed status (open, merged, closed). Refetch the repository or PR. */
  'pull_request.status',
  /** Phase 4: a check step finished on a pull request (status is the check's). */
  'check_run.created',
  /** Phase 5: a defect was recorded or changed status (status is the defect's). Refetch the PR, defects or detail. */
  'defect.status',
  /** Phase 5: a review row was recorded (status is its verdict). */
  'review.created',
  /** Phase 6: a release candidate was cut or changed status or phase (status is the release's). */
  'release.status',
  /** Phase 6: an environment changed status, health, current release or port (status is the environment's). */
  'environment.status',
  /** Phase 6: a deployment was requested or changed status. */
  'deployment.status',
  /** Phase 6: a release review row was recorded (status is its verdict). */
  'release_review.created',
  /** ADR 0019: an MCP connection was added, removed or changed status, provider or sign-in link (status: the connection's). */
  'mcp_connection.status',
  /** ADR 0019: an external board was discovered or its sync status changed (status: its syncStatus). Refetch boards or items. */
  'external_board.status',
] as const;
export type LiveEventType = (typeof LIVE_EVENT_TYPES)[number];

/** Control frames: `resync` (notifications may have been missed: refetch) and `close` (the stream ends; reconnect). */
export const STREAM_CONTROL_EVENTS = ['resync', 'close'] as const;
export type StreamControlEvent = (typeof STREAM_CONTROL_EVENTS)[number];

export const STREAM_CLOSE_REASONS = ['session_ended', 'membership_removed', 'organization_switched', 'server_shutdown'] as const;
export type StreamCloseReason = (typeof STREAM_CLOSE_REASONS)[number];

/**
 * Stream limits and timings. Beyond a cap: 429 RATE_LIMITED with
 * `details: { reason: 'stream_limit', cap: 'session' | 'user' | 'organization' | 'process', limit }`.
 */
export const LIVE_STREAM_LIMITS = {
  perSession: 10,
  perUser: 20,
  perOrganization: 100,
  perProcess: 200,
  heartbeatMs: 15_000,
  revalidateMs: 60_000,
  retryMs: 3_000,
} as const;

export const liveEventSchema = z.object({
  v: z.literal(1),
  organizationId: z.uuid(),
  type: z.enum(LIVE_EVENT_TYPES),
  projectId: z.uuid().optional(),
  taskId: z.uuid().optional(),
  runId: z.uuid().optional(),
  approvalId: z.uuid().optional(),
  agentId: z.uuid().optional(),
  /** `artifact.created` only. */
  artifactId: z.uuid().optional(),
  /** Phase 4: `repository.status`, `pull_request.status`, `check_run.created`. */
  repositoryId: z.uuid().optional(),
  /** Phase 4: `pull_request.status`, `check_run.created`. */
  pullRequestId: z.uuid().optional(),
  /** Phase 4: `check_run.created`. */
  checkRunId: z.uuid().optional(),
  /** Phase 5: `defect.status`. */
  defectId: z.uuid().optional(),
  /** Phase 5: `review.created`; Phase 6: `release_review.created`. */
  reviewId: z.uuid().optional(),
  /** Phase 6: `release.status`, `release_review.created`. */
  releaseId: z.uuid().optional(),
  /** Phase 6: `environment.status`, `deployment.status`. */
  environmentId: z.uuid().optional(),
  /** Phase 6: `deployment.status`. */
  deploymentId: z.uuid().optional(),
  /** ADR 0019: `mcp_connection.status`, `external_board.status`. */
  connectionId: z.uuid().optional(),
  /** ADR 0019: `external_board.status`. */
  boardId: z.uuid().optional(),
  /**
   * The new status (project, task, run, approval, repository, pull request, check run, defect, review verdict) or agent state (enabled,
   * disabled, suspended, archived).
   */
  status: z.string().optional(),
  at: isoDateTimeSchema,
});
export type LiveEvent = z.infer<typeof liveEventSchema>;

export const streamCloseEventSchema = z.object({ reason: z.enum(STREAM_CLOSE_REASONS) });
export type StreamCloseEvent = z.infer<typeof streamCloseEventSchema>;
