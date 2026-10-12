import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import { RELEASE_PHASES, RELEASE_STATUSES, TASK_BLOCKED_REASONS, TASK_KINDS, TASK_STATUSES } from '../orchestration.ts';
import { isoDateTimeSchema, paginationQuerySchema, repeatableQueryParam } from './common.ts';
import { approvalKindSchema } from './approvals.ts';
import { BOARD_PROVIDERS } from './project-source.ts';
import { projectAgentRefSchema } from './projects.ts';
import { boardPullRequestSchema } from './repositories.ts';
import { waitingForSchema } from './waiting.ts';

/** GET /tasks (Task Board). Cross-organization filter ids yield an empty page, never an error. */
export const taskListQuerySchema = paginationQuerySchema.extend({
  projectId: z.uuid().optional(),
  assigneeAgentId: z.uuid().optional(),
  /** Repeatable: `?status=failed&status=cancelled`. */
  status: repeatableQueryParam(z.enum(TASK_STATUSES)).optional(),
  /** Repeatable: `?assigneeRole=FRONTEND&assigneeRole=BACKEND` (REQ-25). Counts honour it. */
  assigneeRole: repeatableQueryParam(z.enum(AGENT_ROLES)).optional(),
});
export type TaskListQuery = z.infer<typeof taskListQuerySchema>;

/** A task card: no objective and never the output. */
export const boardTaskSchema = z.object({
  id: z.uuid(),
  /** Phase 6: `release` for a project's release task. */
  kind: z.enum(TASK_KINDS),
  projectId: z.uuid(),
  projectName: z.string(),
  /** ADR 0019 (REQ-33): the board provider the task's project was imported from; null for hand-written projects. */
  projectSource: z.enum(BOARD_PROVIDERS).nullable(),
  parentTaskId: z.uuid().nullable(),
  title: z.string(),
  assigneeRole: z.enum(AGENT_ROLES),
  assignee: projectAgentRefSchema.nullable(),
  status: z.enum(TASK_STATUSES),
  blockedReason: z.enum(TASK_BLOCKED_REASONS).nullable(),
  attempts: z.number().int().nonnegative(),
  maxAttempts: z.number().int().positive(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
  finishedAt: isoDateTimeSchema.nullable(),
  /** Coding tasks (Phase 4): the latest pull request; null otherwise. */
  latestPullRequest: boardPullRequestSchema.nullable(),
  /** For `awaiting_approval` tasks: which approval they wait for. */
  approvalKind: approvalKindSchema.nullable(),
  /** Phase 6: a release task's latest candidate (version, candidate, status, phase); null otherwise. */
  release: z
    .object({
      releaseId: z.uuid(),
      version: z.string(),
      candidate: z.number().int().positive(),
      status: z.enum(RELEASE_STATUSES),
      phase: z.enum(RELEASE_PHASES).nullable(),
      /** Phase 7 (REQ-47): set while `phase` is `waiting_for_usage_window` and a reviewer's provider is still exhausted. */
      waitingFor: waitingForSchema.nullable(),
    })
    .nullable(),
  /**
   * Phase 7 (REQ-51): set while the task is `queued` and its assignee's current provider is exhausted (derived at read
   * time; null after the reset and for release tasks). Shown to every member.
   */
  waitingFor: waitingForSchema.nullable(),
});
export type BoardTask = z.infer<typeof boardTaskSchema>;

export const taskStatusCountsSchema = z.object(
  Object.fromEntries(TASK_STATUSES.map((status) => [status, z.number().int().nonnegative()])) as Record<
    (typeof TASK_STATUSES)[number],
    z.ZodNumber
  >,
);
export type TaskStatusCounts = z.infer<typeof taskStatusCountsSchema>;

/** Newest first. `counts` covers every status for the same project/agent/role filters (ignoring `status` and the cursor). */
export const taskListResponseSchema = z.object({
  items: z.array(boardTaskSchema),
  nextCursor: z.uuid().nullable(),
  counts: taskStatusCountsSchema,
});
export type TaskListResponse = z.infer<typeof taskListResponseSchema>;

/**
 * POST /tasks/:id/retry responds with the task as it is now (queued, or unchanged on an idempotent repeat), plus the
 * dependents the retry reopened (Phase 5; empty on a repeat).
 */
export const retryTaskResponseSchema = boardTaskSchema.extend({ reopenedTaskIds: z.array(z.uuid()) });
export type RetryTaskResponse = z.infer<typeof retryTaskResponseSchema>;
