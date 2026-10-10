import type { Prisma } from '@aico/database';
import {
  approvalTaskIds,
  type DefectResolutionStatus,
  type ErrorCode,
  isRetryableTask,
  RETRY_EXTENSION_BLOCKED_REASONS,
  ROLE_OUTPUT_SCHEMA_IDS,
  MAX_ACTIVE_PROJECTS_PER_ORGANIZATION,
  OPEN_PROJECT_STATUSES,
  ORCHESTRATION_QUEUE,
  type ProjectStatus,
  TASK_MAX_ATTEMPTS,
  type TaskStatus,
  type UnavailableAgentState,
} from '@aico/shared';
import { checkPreCall, effectiveDailyLimit, orgLimitReached } from './budget.ts';
import { lockOrganizationRow, orgSpentTodayUsd, PAUSED_JOB_DEFER_MS, setQueuedJobsRunAfter, spentTodayUsd } from './queue.ts';
import { enqueueTaskJob, resolveProject, settleCancellingProject, transitionTask } from './workflow.ts';

/**
 * `@aico/orchestration/control`: the owner's controls (pause, resume, cancel, retry, plan decisions) as functions
 * the API runs inside its own transaction, before writing its audit row (A-1). They are the only task-status writes
 * outside the worker, and they go through the same state machine. This module must not import
 * `@aico/agent-runtime` (no model transport code in the API bundle).
 *
 * Lock order: organization → project → approval → agent (the API's order). The worker takes job → organization
 * (only with an organization limit) → project → agent, and never the organization after a project.
 */

type Tx = Prisma.TransactionClient;

export type ControlErrorCode = Extract<
  ErrorCode,
  | 'NOT_FOUND'
  | 'CONFLICT'
  | 'TASK_NOT_RETRYABLE'
  | 'AGENT_UNAVAILABLE'
  | 'AGENT_BUDGET_EXCEEDED'
  | 'ORG_BUDGET_EXCEEDED'
  | 'PROJECT_CANCELLED'
  | 'TOO_MANY_ACTIVE_PROJECTS'
  | 'APPROVAL_ALREADY_DECIDED'
  | 'DEFECT_DECIDED_BY_APPROVAL'
>;

/** A refused control. `details.reason` is a stable machine-readable reason; the message is user-safe. */
export class ControlError extends Error {
  constructor(
    readonly code: ControlErrorCode,
    message: string,
    readonly details: { reason: string } & Record<string, unknown>,
  ) {
    super(message);
    this.name = 'ControlError';
  }
}

export interface ControlResult {
  /** False for an idempotent repeat: nothing was written, and the caller writes no audit row. */
  changed: boolean;
}

/** A project control's outcome: `from` is the status read under the project lock (for the audit row). */
export type ProjectControlResult = ControlResult & { from: ProjectStatus; status: ProjectStatus };

const UNAVAILABLE_AGENT_MESSAGES: Record<UnavailableAgentState, string> = {
  unassigned: 'No agent can take this task. Assign the work to an enabled agent.',
  archived: 'This agent is archived. Assign the work to another agent.',
  disabled: 'The assigned agent is disabled. Enable the agent first.',
  suspended: 'The assigned agent is suspended. Enable the agent first.',
};

const notFound = (resource: string) => new ControlError('NOT_FOUND', `${resource} not found.`, { reason: 'not_found' });

function invalidTransition(status: ProjectStatus, action: string): ControlError {
  return new ControlError('CONFLICT', `A ${status} project cannot be ${action}.`, { reason: 'invalid_transition', status });
}

/** Locks the project row (organization-scoped); a project of another organization is not found. */
async function lockedProject(tx: Tx, organizationId: string, projectId: string): Promise<{ status: ProjectStatus }> {
  const rows = await tx.$queryRaw<{ status: ProjectStatus }[]>`
    SELECT status::text AS status FROM "Project"
    WHERE id = ${projectId}::uuid AND "organizationId" = ${organizationId}::uuid FOR NO KEY UPDATE`;
  const row = rows[0];
  if (!row) throw notFound('Project');
  return row;
}

async function openProjectCount(tx: Tx, organizationId: string, exceptProjectId?: string): Promise<number> {
  return tx.project.count({
    where: {
      organizationId,
      status: { in: [...OPEN_PROJECT_STATUSES] },
      ...(exceptProjectId ? { id: { not: exceptProjectId } } : {}),
    },
  });
}

const tooManyProjects = () =>
  new ControlError(
    'TOO_MANY_ACTIVE_PROJECTS',
    `This organization already has ${MAX_ACTIVE_PROJECTS_PER_ORGANIZATION} open projects. Finish or cancel one first.`,
    { reason: 'too_many_active_projects', limit: MAX_ACTIVE_PROJECTS_PER_ORGANIZATION },
  );

async function assertOrgUnderLimit(tx: Tx, organizationId: string): Promise<void> {
  const organization = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { dailyCostLimitUsd: true } });
  if (organization.dailyCostLimitUsd === null) return;
  const spent = await orgSpentTodayUsd(tx, organizationId);
  if (orgLimitReached(spent, organization.dailyCostLimitUsd)) {
    throw new ControlError('ORG_BUDGET_EXCEEDED', "The organization's daily cost limit has been reached.", {
      reason: 'org_budget_exceeded',
      limitUsd: organization.dailyCostLimitUsd.toFixed(2),
      spentTodayUsd: spent.toFixed(6),
    });
  }
}

/** active → paused: no new run starts; the in-flight run finishes and is kept. */
export async function pauseProject(
  tx: Tx,
  input: { organizationId: string; projectId: string; userId: string },
): Promise<ProjectControlResult> {
  const project = await lockedProject(tx, input.organizationId, input.projectId);
  if (project.status === 'paused') return { changed: false, from: 'paused', status: 'paused' };
  if (project.status !== 'active') throw invalidTransition(project.status, 'paused');
  await tx.project.update({
    where: { id: input.projectId },
    data: { status: 'paused', pausedAt: new Date(), pausedById: input.userId, pausedReason: 'owner' },
  });
  await setQueuedJobsRunAfter(tx, { organizationId: input.organizationId, projectId: input.projectId, delayMs: PAUSED_JOB_DEFER_MS });
  return { changed: true, from: 'active', status: 'paused' };
}

/**
 * paused → active. Refused while the organization is at its daily limit (A-14) or over the open-project cap.
 * Deferred jobs become due at once.
 */
export async function resumeProject(
  tx: Tx,
  input: { organizationId: string; projectId: string },
): Promise<ProjectControlResult> {
  await lockOrganizationRow(tx, input.organizationId);
  const project = await lockedProject(tx, input.organizationId, input.projectId);
  if (project.status === 'active') return { changed: false, from: 'active', status: 'active' };
  if (project.status !== 'paused') throw invalidTransition(project.status, 'resumed');
  await assertOrgUnderLimit(tx, input.organizationId);
  if ((await openProjectCount(tx, input.organizationId, input.projectId)) >= MAX_ACTIVE_PROJECTS_PER_ORGANIZATION) throw tooManyProjects();
  await tx.project.update({
    where: { id: input.projectId },
    data: { status: 'active', pausedAt: null, pausedById: null, pausedReason: null },
  });
  await setQueuedJobsRunAfter(tx, { organizationId: input.organizationId, projectId: input.projectId, delayMs: 0 });
  return { changed: true, from: 'paused', status: 'active' };
}

/**
 * active/paused → cancelling → cancelled (terminal). Waiting tasks are cancelled and a pending plan approval is
 * cancelled at once; a running task is stopped by the worker's next heartbeat, and the project becomes cancelled
 * when nothing runs (now, if nothing does).
 */
export async function cancelProject(
  tx: Tx,
  input: { organizationId: string; projectId: string; userId: string },
): Promise<ProjectControlResult> {
  const project = await lockedProject(tx, input.organizationId, input.projectId);
  if (project.status === 'cancelling' || project.status === 'cancelled') return { changed: false, from: project.status, status: project.status };
  if (project.status !== 'active' && project.status !== 'paused') throw invalidTransition(project.status, 'cancelled');
  const now = new Date();
  // pending/queued/awaiting_approval → cancelled are all state-machine transitions (state-machine.ts).
  await tx.task.updateMany({
    where: { projectId: input.projectId, status: { in: ['pending', 'queued', 'awaiting_approval'] } },
    data: { status: 'cancelled', finishedAt: now },
  });
  // Every pending approval of the project, of every kind (REQ-47: quality gates have a task subject).
  await tx.approval.updateMany({
    where: { organizationId: input.organizationId, projectId: input.projectId, status: 'pending' },
    data: { status: 'cancelled', decidedAt: now },
  });
  // Open pull requests of tasks that are not running are closed now (REQ-24); a running task's run closes its own
  // when the heartbeat aborts it, and a merge that already happened stays recorded. Closing makes their open non-audit
  // defects obsolete (database trigger, REQ-43), including a pull request that waited for a decision.
  await tx.pullRequest.updateMany({
    where: { organizationId: input.organizationId, projectId: input.projectId, status: 'open', task: { status: { not: 'running' } } },
    data: { status: 'closed', closedReason: 'cancelled', closedAt: now, phase: null },
  });
  await tx.project.update({
    where: { id: input.projectId },
    data: { status: 'cancelling', cancelledAt: now, cancelledById: input.userId, pausedAt: null, pausedById: null, pausedReason: null },
  });
  await settleCancellingProject(tx, input.projectId);
  const after = await tx.project.findUniqueOrThrow({ where: { id: input.projectId }, select: { status: true } });
  return { changed: true, from: project.status, status: after.status };
}

/**
 * Re-queues a `failed` task, or one `blocked` for budget or an unavailable agent (REQ-14, A-12), on its existing
 * job row and key (C-4). Dependents blocked on it are reopened transitively (A-15), and a finished project
 * reopens. A task already back in line (an earlier retry) is an idempotent no-op.
 *
 * Phase 5 retry extension (REQ-17, A-10): a task blocked `no_eligible_agent`, `role_not_runnable_until_phase_5` or
 * `dependency_not_runnable_until_phase_5` is retried only when it is a child of an Engineering Lead task; the first two
 * get the oldest eligible agent of the role and its output schema; the third needs every dependency succeeded.
 * Dependents blocked `dependency_not_runnable_until_phase_5` reopen as well.
 */
export async function retryTask(
  tx: Tx,
  input: { organizationId: string; taskId: string; defaultDailyLimitUsd: string | null; queue?: string },
): Promise<ControlResult & { projectReopened: boolean; reopenedTaskIds: string[]; projectId: string; from: TaskStatus }> {
  const ref = await tx.task.findFirst({ where: { id: input.taskId, organizationId: input.organizationId }, select: { projectId: true } });
  if (!ref) throw notFound('Task');
  await lockOrganizationRow(tx, input.organizationId);
  const project = await lockedProject(tx, input.organizationId, ref.projectId);
  const task = await tx.task.findUniqueOrThrow({
    where: { id: input.taskId },
    include: { assignee: { include: { currentConfigVersion: true } } },
  });
  const unchanged = { changed: false, projectReopened: false, reopenedTaskIds: [], projectId: ref.projectId, from: task.status };
  if (task.status === 'pending' || task.status === 'queued' || task.status === 'running') return unchanged;
  if (!isRetryableTask(task)) {
    throw new ControlError('TASK_NOT_RETRYABLE', 'This task cannot be retried.', {
      reason: task.status === 'blocked' ? 'blocked_reason' : 'status',
      status: task.status,
      blockedReason: task.blockedReason,
    });
  }
  if (project.status === 'cancelling' || project.status === 'cancelled') {
    throw new ControlError('PROJECT_CANCELLED', 'The project was cancelled; its tasks cannot be retried.', { reason: 'project_cancelled' });
  }
  let assign: { agentId: string; outputSchemaId: string } | null = null;
  let agent = task.assignee;
  if (task.status === 'blocked' && task.blockedReason !== null && RETRY_EXTENSION_BLOCKED_REASONS.includes(task.blockedReason)) {
    const parent = task.parentTaskId ? await tx.task.findUnique({ where: { id: task.parentTaskId }, select: { assigneeRole: true } }) : null;
    if (parent?.assigneeRole !== 'ENGINEERING_LEAD') {
      throw new ControlError('TASK_NOT_RETRYABLE', 'Only engineering tasks of a technical plan can be retried this way.', {
        reason: 'not_engineering_task',
        status: task.status,
        blockedReason: task.blockedReason,
      });
    }
    if (task.blockedReason === 'dependency_not_runnable_until_phase_5') {
      const waiting = await tx.taskDependency.count({ where: { taskId: task.id, dependsOn: { status: { not: 'succeeded' } } } });
      if (waiting > 0) {
        throw new ControlError('TASK_NOT_RETRYABLE', 'Retry the tasks it depends on first; this task runs once they succeed.', {
          reason: 'dependencies_not_done',
          status: task.status,
          blockedReason: task.blockedReason,
        });
      }
    } else {
      const eligible = await tx.agent.findFirst({
        where: { organizationId: input.organizationId, role: task.assigneeRole, enabled: true, archivedAt: null, suspendedAt: null, currentConfigVersionId: { not: null } },
        orderBy: { id: 'asc' },
        include: { currentConfigVersion: true },
      });
      if (!eligible) {
        throw new ControlError('AGENT_UNAVAILABLE', UNAVAILABLE_AGENT_MESSAGES.unassigned, { reason: 'agent_unavailable', agentState: 'unassigned' });
      }
      agent = eligible;
      // The orchestrator-added test plan task keeps its schema; every other role gets its own (REQ-17 b).
      assign = { agentId: eligible.id, outputSchemaId: task.outputSchemaId === 'qa.test_plan' ? 'qa.test_plan' : ROLE_OUTPUT_SCHEMA_IDS[task.assigneeRole] };
    }
  }
  const config = agent?.currentConfigVersion ?? null;
  const agentState: UnavailableAgentState | null =
    agent === null || config === null
      ? 'unassigned'
      : agent.archivedAt !== null
        ? 'archived'
        : agent.suspendedAt !== null
          ? 'suspended'
          : !agent.enabled
            ? 'disabled'
            : null;
  if (agent === null || config === null || agentState !== null) {
    throw new ControlError('AGENT_UNAVAILABLE', UNAVAILABLE_AGENT_MESSAGES[agentState ?? 'unassigned'], {
      reason: 'agent_unavailable',
      agentState: agentState ?? 'unassigned',
    });
  }
  const spent = await spentTodayUsd(tx, input.organizationId, agent.id);
  const limit = effectiveDailyLimit(config.dailyCostLimitUsd, input.defaultDailyLimitUsd);
  if (checkPreCall({ spentTodayUsd: spent, dailyLimitUsd: limit })) {
    throw new ControlError('AGENT_BUDGET_EXCEEDED', "The assigned agent has reached today's cost limit.", {
      reason: 'agent_budget_exceeded',
      limitUsd: limit?.toFixed(2) ?? null,
      spentTodayUsd: spent.toFixed(6),
    });
  }
  await assertOrgUnderLimit(tx, input.organizationId);
  const reopen = project.status === 'completed' || project.status === 'failed';
  if (reopen && (await openProjectCount(tx, input.organizationId)) >= MAX_ACTIVE_PROJECTS_PER_ORGANIZATION) throw tooManyProjects();

  await transitionTask(tx, task.id, task.status, 'queued', {
    blockedReason: null,
    finishedAt: null,
    // "attempt n of max" stays coherent: this retry grants a fresh set of attempts.
    maxAttempts: task.attempts + TASK_MAX_ATTEMPTS,
    ...(assign ? { assigneeAgentId: assign.agentId, outputSchemaId: assign.outputSchemaId } : {}),
  });
  // A paused project's work is parked until resume (which makes it due), like any other job of the project (CR-6).
  await enqueueTaskJob(tx, {
    organizationId: input.organizationId,
    taskId: task.id,
    queue: input.queue ?? ORCHESTRATION_QUEUE,
    delayMs: project.status === 'paused' ? PAUSED_JOB_DEFER_MS : 0,
  });

  const reopenedTaskIds: string[] = [];
  let frontier = [task.id];
  while (frontier.length > 0) {
    const dependents = await tx.taskDependency.findMany({
      where: { dependsOnTaskId: { in: frontier }, task: { status: 'blocked', blockedReason: { in: ['dependency_not_satisfiable', 'dependency_not_runnable_until_phase_5'] } } },
      select: { taskId: true },
    });
    const next = [...new Set(dependents.map((d) => d.taskId))].filter((id) => !reopenedTaskIds.includes(id));
    for (const id of next) {
      await transitionTask(tx, id, 'blocked', 'pending', { blockedReason: null, finishedAt: null });
      reopenedTaskIds.push(id);
    }
    frontier = next;
  }
  if (reopen) {
    await tx.project.update({ where: { id: ref.projectId }, data: { status: 'active', completedAt: null } });
  }
  await resolveProject(tx, { projectId: ref.projectId, queue: input.queue ?? ORCHESTRATION_QUEUE });
  return { changed: true, projectReopened: reopen, reopenedTaskIds, projectId: ref.projectId, from: task.status };
}

/**
 * Approves or rejects a pending approval (REQ-15). A plan: its tasks become pending and dependency-free ones are
 * enqueued (their jobs wait while the project is paused); rejected, they are cancelled with `plan_rejected`, and the
 * project completes when nothing else can run. A quality gate (Phase 5, REQ-47): approve (reason required) accepts the
 * pull request's open blocking defects and the listed ones, and requeues the task with fresh attempts (its next run
 * merges, REQ-48); reject closes the pull request `gate_rejected` (its open non-audit defects become obsolete by
 * trigger) and fails the task. Lock order: organization → project → approval → defects. Repeating the same decision is
 * a no-op; the opposite decision, or deciding a cancelled approval, is refused.
 */
export async function decideApproval(
  tx: Tx,
  input: {
    organizationId: string;
    approvalId: string;
    userId: string;
    decision: 'approve' | 'reject';
    reason?: string;
    queue?: string;
  },
): Promise<ControlResult & { projectId: string; kind: string }> {
  const ref = await tx.approval.findFirst({
    where: { id: input.approvalId, organizationId: input.organizationId },
    select: { projectId: true, kind: true },
  });
  if (!ref) throw notFound('Approval');
  if (ref.kind === 'quality_gate') await lockOrganizationRow(tx, input.organizationId);
  await lockedProject(tx, input.organizationId, ref.projectId);
  const [approval] = await tx.$queryRaw<{ status: string; payload: unknown }[]>`
    SELECT status::text AS status, payload FROM "Approval" WHERE id = ${input.approvalId}::uuid FOR NO KEY UPDATE`;
  const target = input.decision === 'approve' ? 'approved' : 'rejected';
  if (approval?.status === target) return { changed: false, projectId: ref.projectId, kind: ref.kind };
  if (approval?.status !== 'pending') {
    throw new ControlError('APPROVAL_ALREADY_DECIDED', 'This approval was already decided or cancelled.', {
      reason: 'already_decided',
      status: approval?.status ?? null,
    });
  }
  const now = new Date();
  await tx.approval.update({
    where: { id: input.approvalId },
    // A-24: the reason is stored for either decision when given.
    data: { status: target, decidedById: input.userId, decidedAt: now, reason: input.reason ?? null },
  });
  if (ref.kind === 'quality_gate') {
    await decideQualityGate(tx, { ...input, projectId: ref.projectId, payload: approval.payload, now });
    await resolveProject(tx, { projectId: ref.projectId, queue: input.queue ?? ORCHESTRATION_QUEUE });
    return { changed: true, projectId: ref.projectId, kind: ref.kind };
  }
  // Only the tasks this approval lists move (REQ-10): a project can wait on a project_plan and a technical_plan
  // approval. awaiting_approval → pending | cancelled are state-machine transitions (state-machine.ts).
  const payload = approval.payload as { tasks?: { taskId?: unknown }[] } | null;
  const taskIds = approvalTaskIds({ tasks: (payload?.tasks ?? []).filter((t): t is { taskId: string } => typeof t.taskId === 'string') });
  await tx.task.updateMany({
    where: { projectId: ref.projectId, status: 'awaiting_approval', id: { in: taskIds } },
    data: input.decision === 'approve' ? { status: 'pending' } : { status: 'cancelled', blockedReason: 'plan_rejected', finishedAt: now },
  });
  await resolveProject(tx, { projectId: ref.projectId, queue: input.queue ?? ORCHESTRATION_QUEUE });
  return { changed: true, projectId: ref.projectId, kind: ref.kind };
}

async function decideQualityGate(
  tx: Tx,
  input: { organizationId: string; projectId: string; userId: string; decision: 'approve' | 'reject'; reason?: string; payload: unknown; now: Date },
): Promise<void> {
  const payload = input.payload as { taskId?: unknown; pullRequest?: { id?: unknown }; blockingDefects?: { defectId?: unknown }[] } | null;
  const taskId = typeof payload?.taskId === 'string' ? payload.taskId : null;
  const pullRequestId = typeof payload?.pullRequest?.id === 'string' ? payload.pullRequest.id : null;
  if (!taskId || !pullRequestId) throw new ControlError('CONFLICT', 'This quality gate approval is malformed.', { reason: 'malformed_approval' });
  const task = await tx.task.findFirst({ where: { id: taskId, projectId: input.projectId }, select: { id: true, status: true, attempts: true } });
  if (!task) throw notFound('Task');
  if (input.decision === 'approve') {
    // The listed defects (audit ones of earlier pull requests included) and every open blocking one of this pull request.
    const listed = (payload?.blockingDefects ?? []).flatMap((d) => (typeof d.defectId === 'string' ? [d.defectId] : []));
    // P-8: lock only what this decision writes (the listed defects and this pull request's open ones), in id order.
    // Every other defect status writer holds the project lock (reviews, the audit, resolveDefect) except the close
    // trigger (closeIfOpen runs without it), which locks the pull request row first and then its open non-audit
    // defects in no set order. Taking the pull request row first here as well orders this decision after (or before)
    // any close of the same pull request, so the two never deadlock on its defects; the listed audit defects of other
    // pull requests are never touched by that trigger.
    await tx.$queryRaw`SELECT id FROM "PullRequest" WHERE id = ${pullRequestId}::uuid FOR NO KEY UPDATE`;
    await tx.$queryRaw`
      SELECT id FROM "Defect"
      WHERE "organizationId" = ${input.organizationId}::uuid AND status = 'open'
        AND (id = ANY(${listed}::uuid[]) OR "pullRequestId" = ${pullRequestId}::uuid)
      ORDER BY id FOR NO KEY UPDATE`;
    await tx.defect.updateMany({
      where: {
        organizationId: input.organizationId,
        status: 'open',
        OR: [{ id: { in: listed } }, { pullRequestId, blocking: true }],
      },
      data: { status: 'accepted', resolvedAt: input.now, resolvedById: input.userId, resolutionReason: input.reason ?? null },
    });
    if (task.status === 'awaiting_approval') {
      await transitionTask(tx, task.id, 'awaiting_approval', 'pending', { maxAttempts: task.attempts + TASK_MAX_ATTEMPTS });
    }
    return;
  }
  await tx.pullRequest.updateMany({
    where: { id: pullRequestId, status: 'open' },
    data: { status: 'closed', closedReason: 'gate_rejected', closedAt: input.now, phase: null },
  });
  if (task.status === 'awaiting_approval') await transitionTask(tx, task.id, 'awaiting_approval', 'failed');
}

/**
 * An Admin resolves an open **non-blocking** defect (REQ-59): `accepted` or `wont_fix` with a reason. A blocking defect
 * is decided only through its pull request's quality-gate approval (409 DEFECT_DECIDED_BY_APPROVAL). Repeating the same
 * resolution is a no-op; another one on a resolved defect is refused (409 CONFLICT `defect_already_resolved`).
 */
export async function resolveDefect(
  tx: Tx,
  input: { organizationId: string; defectId: string; userId: string; status: DefectResolutionStatus; reason: string },
): Promise<ControlResult & { projectId: string; severity: string; source: string }> {
  const ref = await tx.defect.findFirst({ where: { id: input.defectId, organizationId: input.organizationId }, select: { projectId: true } });
  if (!ref) throw notFound('Defect');
  await lockedProject(tx, input.organizationId, ref.projectId);
  const [defect] = await tx.$queryRaw<{ status: string; blocking: boolean; severity: string; source: string }[]>`
    SELECT status::text AS status, blocking, severity::text AS severity, source::text AS source FROM "Defect"
    WHERE id = ${input.defectId}::uuid FOR NO KEY UPDATE`;
  if (!defect) throw notFound('Defect');
  const result = { projectId: ref.projectId, severity: defect.severity, source: defect.source };
  if (defect.status === input.status) return { changed: false, ...result };
  if (defect.status !== 'open') {
    throw new ControlError('CONFLICT', 'This defect was already resolved.', { reason: 'defect_already_resolved', status: defect.status });
  }
  if (defect.blocking) {
    throw new ControlError('DEFECT_DECIDED_BY_APPROVAL', 'A blocking defect is decided through its pull request’s quality-gate approval.', {
      reason: 'defect_decided_by_approval',
    });
  }
  const { count } = await tx.defect.updateMany({
    where: { id: input.defectId, status: 'open' },
    data: { status: input.status, resolvedAt: new Date(), resolvedById: input.userId, resolutionReason: input.reason },
  });
  if (count !== 1) throw new ControlError('CONFLICT', 'This defect changed while this request ran.', { reason: 'concurrent_change' });
  return { changed: true, ...result };
}

export { budgetState, effectiveDailyLimit, orgLimitReached } from './budget.ts';
export { orgSpentTodayUsd, spentTodayUsd } from './queue.ts';
export { TaskConflictError } from './workflow.ts';
