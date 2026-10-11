import { ensureEnvironmentRow, type Prisma } from '@aico/database';
import {
  approvalNeeded,
  DEPLOYMENTS_QUEUE,
  ENGINEERING_TASK_ROLES,
  type DeploymentAction,
  type EnvironmentName,
  hasAtLeastRole,
  type MemberRole,
  productionReleasePayloadSchema,
  type ProductionReleasePayload,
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
import { enqueueTaskJob, RELEASE_TASK, releaseTaskKey, resolveProject, settleCancellingProject, transitionTask } from './workflow.ts';
import {
  buildProductionPayload,
  cycleReleases,
  environmentCapacityBlock,
  enqueueDeployJob,
  makeWaitingProductionJobsDue,
  productionGate,
  productionDecisionBlock,
  readReleasePolicyOf,
  releaseEnvironmentSlot,
  releaseScope,
  reserveEnvironmentSlot,
  stricterApproverRole,
} from './delivery-rules.ts';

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
  | 'VALIDATION_FAILED'
  | 'DEPLOYMENT_IN_PROGRESS'
  | 'RELEASE_NOT_DEPLOYABLE'
  | 'RELEASE_IMAGE_MISSING'
  | 'ENVIRONMENT_CAPACITY'
  | 'RELEASE_TASK_EXISTS'
  | 'RELEASE_POLICY_DISABLED'
  | 'APPROVER_ROLE_REQUIRED'
  | 'SEPARATION_OF_DUTIES'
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
  // Phase 6 (REQ-96, A-19): waiting deployments are cancelled (environments keep serving; a running operation finishes),
  // and releases end cancelled unless their release run is running (it aborts at its next heartbeat and ends them).
  const waiting = await tx.deployment.findMany({ where: { projectId: input.projectId, status: { in: ['awaiting_approval', 'waiting', 'queued'] } }, select: { id: true, environmentId: true } });
  for (const deployment of waiting) await cancelWaitingDeployment(tx, deployment.id, now);
  const releaseRunning = await tx.task.count({ where: { projectId: input.projectId, kind: 'release', status: 'running' } });
  if (releaseRunning === 0) {
    const open = await tx.release.findMany({ where: { projectId: input.projectId, status: { in: ['building', 'verifying', 'verified'] } }, select: { id: true } });
    if (open.length > 0) {
      await tx.release.updateMany({ where: { id: { in: open.map((r) => r.id) } }, data: { status: 'cancelled', phase: null } });
      await tx.defect.updateMany({ where: { releaseId: { in: open.map((r) => r.id) }, status: 'open' }, data: { status: 'obsolete', resolvedAt: now } });
    }
  }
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
    /** Phase 6: the decider's membership role (production releases check the policy's approver role). */
    role?: MemberRole;
    /** Phase 6: the deployments queue for an approved manual production deploy. */
    deployQueue?: string;
    maxRunningEnvironments?: number;
    /** S6-3: WORKER_MAX_ENVIRONMENTS_PER_ORG (default the host's limit). */
    maxEnvironmentsPerOrganization?: number;
  },
): Promise<ControlResult & { projectId: string; kind: string }> {
  const ref = await tx.approval.findFirst({
    where: { id: input.approvalId, organizationId: input.organizationId },
    select: { projectId: true, kind: true },
  });
  if (!ref) throw notFound('Approval');
  if (ref.kind === 'quality_gate' || ref.kind === 'production_release') await lockOrganizationRow(tx, input.organizationId);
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
  // Phase 6 (REQ-67): the approver role, separation of duties and the reason rule, before anything is written.
  let production: ProductionReleasePayload | null = null;
  if (ref.kind === 'production_release') {
    production = productionReleasePayloadSchema.parse(approval.payload);
    const block = await productionDecisionBlock(tx, { organizationId: input.organizationId, userId: input.userId, role: input.role ?? 'VIEWER', payload: production, forReject: input.decision === 'reject' });
    if (block === 'approver_role') {
      // S6-8: the stricter of the role snapshotted on the approval and the live policy's.
      const approverRole = stricterApproverRole(production.policy.approverRole, (await readReleasePolicyOf(tx, input.organizationId)).approverRole);
      throw new ControlError('APPROVER_ROLE_REQUIRED', `Only ${approverRole === 'OWNER' ? 'owners' : 'owners and admins'} decide production releases.`, { reason: 'approver_role', approverRole });
    }
    if (block) {
      throw new ControlError(
        'SEPARATION_OF_DUTIES',
        block === 'requested_deployment' ? 'You requested this deployment, so another approver must decide.' : 'You accepted a risk in this release, so another approver must decide.',
        { reason: block },
      );
    }
    if (input.decision === 'approve' && production.openBlockingReleaseDefectIds.length > 0 && !input.reason) {
      throw new ControlError('VALIDATION_FAILED', 'Give a reason for accepting the open blocking defects.', { reason: 'reason_required', fieldErrors: { reason: ['Required'] } });
    }
  }
  await tx.approval.update({
    where: { id: input.approvalId },
    // A-24: the reason is stored for either decision when given.
    data: { status: target, decidedById: input.userId, decidedAt: now, reason: input.reason ?? null },
  });
  if (production) {
    await decideProductionRelease(tx, { ...input, approvalId: input.approvalId, projectId: ref.projectId, payload: production, now });
    await resolveProject(tx, { projectId: ref.projectId, queue: input.queue ?? ORCHESTRATION_QUEUE });
    return { changed: true, projectId: ref.projectId, kind: ref.kind };
  }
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


// ---------------------------------------------------------------------------------------------------------------------
// Phase 6: releases and deployments (ADRs 0015–0017).

async function cancelWaitingDeployment(tx: Tx, deploymentId: string, now: Date): Promise<void> {
  const deployment = await tx.deployment.findUniqueOrThrow({ where: { id: deploymentId }, select: { status: true, approvalId: true, environmentId: true } });
  await tx.deployment.updateMany({ where: { id: deploymentId, status: { in: ['awaiting_approval', 'waiting', 'queued'] } }, data: { status: 'cancelled', phase: null, finishedAt: now } });
  if (deployment.approvalId) await tx.approval.updateMany({ where: { id: deployment.approvalId, status: 'pending' }, data: { status: 'cancelled', decidedAt: now } });
  await tx.job.updateMany({ where: { idempotencyKey: `deploy:${deploymentId}`, status: 'queued' }, data: { status: 'done', leaseToken: null } });
  if (deployment.status === 'queued') await releaseEnvironmentSlot(tx, deployment.environmentId);
}

/** Production release decision effects (REQ-68). */
async function decideProductionRelease(
  tx: Tx,
  input: {
    organizationId: string;
    userId: string;
    decision: 'approve' | 'reject';
    reason?: string;
    projectId: string;
    payload: ProductionReleasePayload;
    now: Date;
    deployQueue?: string;
    maxRunningEnvironments?: number;
    maxEnvironmentsPerOrganization?: number;
    approvalId: string;
  },
): Promise<void> {
  const { payload, now } = input;
  if (input.decision === 'approve') {
    if (payload.openBlockingReleaseDefectIds.length > 0) {
      await tx.$queryRaw`SELECT id FROM "Defect" WHERE id = ANY(${payload.openBlockingReleaseDefectIds}::uuid[]) AND status = 'open' ORDER BY id FOR NO KEY UPDATE`;
      await tx.defect.updateMany({
        where: { organizationId: input.organizationId, id: { in: payload.openBlockingReleaseDefectIds }, status: 'open' },
        data: { status: 'accepted', resolvedAt: now, resolvedById: input.userId, resolutionReason: input.reason ?? null },
      });
    }
    if (payload.trigger === 'release_pipeline') {
      const approval = await tx.approval.findUniqueOrThrow({ where: { id: input.approvalId }, select: { subjectId: true } });
      const task = await tx.task.findFirst({ where: { id: approval.subjectId, projectId: input.projectId }, select: { id: true, status: true, attempts: true } });
      if (task?.status === 'awaiting_approval') await transitionTask(tx, task.id, 'awaiting_approval', 'pending', { maxAttempts: task.attempts + TASK_MAX_ATTEMPTS });
      return;
    }
    if (!payload.deploymentId) return;
    const deployment = await tx.deployment.findUniqueOrThrow({ where: { id: payload.deploymentId }, select: { id: true, status: true, environmentId: true, action: true } });
    if (deployment.status !== 'awaiting_approval') return;
    const gate = productionGate(await readReleasePolicyOf(tx, input.organizationId), now);
    if (gate.open) {
      await reserveEnvironmentSlot(tx, deployment.environmentId, {
        maxRunningEnvironments: input.maxRunningEnvironments ?? Number.MAX_SAFE_INTEGER,
        ...(input.maxEnvironmentsPerOrganization !== undefined ? { maxEnvironmentsPerOrganization: input.maxEnvironmentsPerOrganization } : {}),
      });
      await tx.deployment.update({ where: { id: deployment.id }, data: { status: 'queued' } });
      await enqueueDeployJob(tx, { organizationId: input.organizationId, projectId: input.projectId, deploymentId: deployment.id, queue: input.deployQueue ?? DEPLOYMENTS_QUEUE });
    } else {
      await tx.deployment.update({ where: { id: deployment.id }, data: { status: 'waiting', notBefore: gate.notBefore } });
      await enqueueDeployJob(tx, { organizationId: input.organizationId, projectId: input.projectId, deploymentId: deployment.id, queue: input.deployQueue ?? DEPLOYMENTS_QUEUE, runAfter: gate.notBefore ?? new Date(now.getTime() + 60 * 60_000) });
    }
    return;
  }
  // Reject.
  if (payload.trigger === 'release_pipeline') {
    const release = await tx.release.findUniqueOrThrow({ where: { id: payload.releaseId }, select: { id: true, taskId: true } });
    await tx.release.updateMany({ where: { id: release.id, status: 'verified' }, data: { status: 'rejected', phase: null, failureDetail: 'release_rejected' } });
    const cycle = (await cycleReleases(tx, release.taskId)).map((r) => r.id);
    await tx.defect.updateMany({ where: { releaseId: { in: [release.id, ...cycle] }, status: 'open' }, data: { status: 'obsolete', resolvedAt: now } });
    const task = await tx.task.findUnique({ where: { id: release.taskId }, select: { id: true, status: true } });
    if (task?.status === 'awaiting_approval') await transitionTask(tx, task.id, 'awaiting_approval', 'failed');
    return;
  }
  if (payload.deploymentId) await tx.deployment.updateMany({ where: { id: payload.deploymentId, status: 'awaiting_approval' }, data: { status: 'rejected', finishedAt: now } });
}

/**
 * POST /projects/:id/releases (REQ-19, A-23): creates the release task of a project that has none, under the
 * organization lock then the project lock. The task depends on every engineering task (and the test plan); a finished
 * project reopens under the open-projects cap and the release is queued.
 */
export async function createReleaseTask(
  tx: Tx,
  input: { organizationId: string; projectId: string; queue?: string },
): Promise<{ taskId: string; projectReopened: boolean; projectName: string }> {
  await lockOrganizationRow(tx, input.organizationId);
  const project = await lockedProject(tx, input.organizationId, input.projectId);
  if (project.status === 'cancelling' || project.status === 'cancelled') {
    throw new ControlError('PROJECT_CANCELLED', 'The project was cancelled; it cannot be released.', { reason: 'project_cancelled' });
  }
  if ((await tx.task.count({ where: { projectId: input.projectId, kind: 'release' } })) > 0) {
    throw new ControlError('RELEASE_TASK_EXISTS', 'This project already has its release task.', { reason: 'release_task_exists' });
  }
  if (!(await readReleasePolicyOf(tx, input.organizationId)).enabled) {
    throw new ControlError('RELEASE_POLICY_DISABLED', "The organization's release policy is off.", { reason: 'release_policy_disabled' });
  }
  const repository = await tx.repository.findUnique({ where: { projectId: input.projectId }, select: { status: true, origin: true } });
  // ADR 0018 (C-20, A-4, REQ-33): releases and environments need a repository created from the project template.
  if (repository?.origin === 'linked') {
    throw new ControlError('CONFLICT', 'Releases aren’t available for linked repositories yet.', { reason: 'linked_repository' });
  }
  if (repository?.status !== 'ready') throw new ControlError('CONFLICT', 'The project has no repository to release.', { reason: 'no_repository' });
  const lead = await tx.task.findFirst({ where: { projectId: input.projectId, assigneeRole: 'ENGINEERING_LEAD', kind: 'work' }, orderBy: { createdAt: 'asc' }, select: { id: true, assigneeAgentId: true } });
  const engineering = lead
    ? await tx.task.findMany({ where: { projectId: input.projectId, parentTaskId: lead.id, assigneeRole: { in: [...ENGINEERING_TASK_ROLES] } }, select: { id: true, status: true, delegationKey: true } })
    : [];
  if (!lead || engineering.length === 0 || engineering.some((t) => t.status !== 'succeeded')) {
    throw new ControlError('CONFLICT', 'Every engineering task must have succeeded first.', { reason: 'engineering_not_done' });
  }
  const reopen = project.status === 'completed' || project.status === 'failed';
  if (reopen && (await openProjectCount(tx, input.organizationId)) >= MAX_ACTIVE_PROJECTS_PER_ORGANIZATION) throw tooManyProjects();
  const task = await tx.task.create({
    data: {
      organizationId: input.organizationId,
      projectId: input.projectId,
      parentTaskId: lead.id,
      kind: 'release',
      title: RELEASE_TASK.title,
      objective: RELEASE_TASK.objective,
      acceptanceCriteria: RELEASE_TASK.acceptanceCriteria,
      assigneeRole: 'ENGINEERING_LEAD',
      assigneeAgentId: lead.assigneeAgentId,
      createdByAgentId: null,
      delegationKey: releaseTaskKey(new Set(engineering.flatMap((t) => (t.delegationKey ? [t.delegationKey] : [])))),
      status: 'pending',
      outputSchemaId: null,
      maxAttempts: TASK_MAX_ATTEMPTS,
    },
    select: { id: true },
  });
  await tx.taskDependency.createMany({ data: engineering.map((t) => ({ organizationId: input.organizationId, taskId: task.id, dependsOnTaskId: t.id })) });
  if (reopen) await tx.project.update({ where: { id: input.projectId }, data: { status: 'active', completedAt: null } });
  await resolveProject(tx, { projectId: input.projectId, queue: input.queue ?? ORCHESTRATION_QUEUE });
  const name = (await tx.project.findUniqueOrThrow({ where: { id: input.projectId }, select: { name: true } })).name;
  return { taskId: task.id, projectReopened: reopen, projectName: name };
}

export interface RequestDeploymentInput {
  organizationId: string;
  userId: string;
  userName: string;
  role: MemberRole;
  target: { environmentId: string } | { projectId: string; name: EnvironmentName };
  action: DeploymentAction;
  releaseId?: string;
  reason?: string;
  maxRunningEnvironments: number;
  /** S6-3: WORKER_MAX_ENVIRONMENTS_PER_ORG (default the host's limit). */
  maxEnvironmentsPerOrganization?: number;
  deployQueue?: string;
}

/**
 * POST /environments/:id/deployments and POST /projects/:id/environments/:name/deployments (REQ-72, REQ-77): one
 * transaction (organization → project → environment). Writes the Deployment and either its job (queued, or waiting for a
 * window or a freeze) or a pending `production_release` approval. Rollback and stop are never held (A-10, REQ-74).
 */
export async function requestDeployment(
  tx: Tx,
  input: RequestDeploymentInput,
): Promise<{ changed: true; deploymentId: string; projectId: string; projectName: string; environmentId: string; environmentName: EnvironmentName; status: string; approvalId: string | null }> {
  await lockOrganizationRow(tx, input.organizationId);
  let environmentId: string;
  let projectId: string;
  if ('environmentId' in input.target) {
    const env = await tx.environment.findFirst({ where: { id: input.target.environmentId, organizationId: input.organizationId }, select: { id: true, projectId: true } });
    if (!env) throw notFound('Environment');
    environmentId = env.id;
    projectId = env.projectId;
    await lockedProject(tx, input.organizationId, projectId);
  } else {
    projectId = input.target.projectId;
    await lockedProject(tx, input.organizationId, projectId);
    // A-41: the first deploy creates the environment (port null; the worker allocates it).
    environmentId = (await ensureEnvironmentRow(tx, { organizationId: input.organizationId, projectId, name: input.target.name })).id;
  }
  const [env] = await tx.$queryRaw<{ id: string; name: EnvironmentName; desiredState: string; status: string; currentReleaseId: string | null; previousReleaseId: string | null }[]>`
    SELECT id, name::text AS name, "desiredState", status, "currentReleaseId", "previousReleaseId" FROM "Environment" WHERE id = ${environmentId}::uuid FOR NO KEY UPDATE`;
  if (!env) throw notFound('Environment');
  const production = env.name === 'production';
  const policy = await readReleasePolicyOf(tx, input.organizationId);
  if (production && input.action === 'deploy' && !input.reason) {
    throw new ControlError('VALIDATION_FAILED', 'Give a reason for a production deploy.', { reason: 'reason_required', fieldErrors: { reason: ['Required'] } });
  }
  if (production && input.action === 'deploy' && !hasAtLeastRole(input.role, policy.approverRole)) {
    throw new ControlError('APPROVER_ROLE_REQUIRED', 'Only owners request production deploys under this release policy.', { reason: 'approver_role', approverRole: policy.approverRole });
  }
  const active = await tx.deployment.findFirst({ where: { environmentId, status: { in: ['queued', 'running'] } }, select: { id: true, status: true } });
  if (active) throw new ControlError('DEPLOYMENT_IN_PROGRESS', 'Another operation on this environment has not finished.', { reason: 'in_progress', deploymentId: active.id });
  if (input.action === 'deploy') {
    const pending = await tx.deployment.findFirst({ where: { environmentId, action: 'deploy', status: { in: ['awaiting_approval', 'waiting'] } }, select: { id: true } });
    if (pending) throw new ControlError('DEPLOYMENT_IN_PROGRESS', 'A deploy request of this environment is still waiting.', { reason: 'pending_request', deploymentId: pending.id });
  }
  let releaseId: string | null = null;
  const missing = () => new ControlError('RELEASE_IMAGE_MISSING', "The release's image is no longer in the image store.", { reason: 'image_removed' });
  if (input.action === 'deploy') {
    const release = await tx.release.findFirst({ where: { id: input.releaseId, organizationId: input.organizationId }, select: { id: true, projectId: true, status: true, imageId: true, imageRemovedAt: true } });
    if (!release) throw notFound('Release');
    if (release.projectId !== projectId) throw new ControlError('RELEASE_NOT_DEPLOYABLE', 'This release belongs to another project.', { reason: 'other_project' });
    if (!release.imageId) throw new ControlError('RELEASE_NOT_DEPLOYABLE', 'This release has no image.', { reason: 'no_image' });
    if (release.imageRemovedAt) throw missing();
    if (production && release.status !== 'verified' && release.status !== 'released') {
      throw new ControlError('RELEASE_NOT_DEPLOYABLE', 'Production takes only verified or released releases.', { reason: 'not_verified' });
    }
    if (env.currentReleaseId === release.id && env.desiredState === 'running') throw new ControlError('CONFLICT', 'This release is already current.', { reason: 'already_current' });
    releaseId = release.id;
  } else if (input.action === 'rollback') {
    if (!env.previousReleaseId) throw new ControlError('RELEASE_NOT_DEPLOYABLE', 'There is no previous release to roll back to.', { reason: 'no_previous_release' });
    const previous = await tx.release.findUniqueOrThrow({ where: { id: env.previousReleaseId }, select: { imageRemovedAt: true } });
    if (previous.imageRemovedAt) throw missing();
    releaseId = env.previousReleaseId;
  } else if (input.action === 'stop') {
    if (env.desiredState === 'stopped' && env.status !== 'running') throw new ControlError('CONFLICT', 'This environment is already stopped.', { reason: 'already_stopped' });
  } else {
    if (!env.currentReleaseId) throw new ControlError('RELEASE_NOT_DEPLOYABLE', 'This environment has no release to start.', { reason: 'no_current_release' });
    if (env.desiredState === 'running' && env.status === 'running') throw new ControlError('CONFLICT', 'This environment is already running.', { reason: 'already_running' });
    const current = await tx.release.findUniqueOrThrow({ where: { id: env.currentReleaseId }, select: { imageRemovedAt: true } });
    if (current.imageRemovedAt) throw missing();
    releaseId = env.currentReleaseId;
  }
  const needsSlot = (input.action === 'deploy' || input.action === 'start') && env.desiredState !== 'running';
  const limits = { maxRunningEnvironments: input.maxRunningEnvironments, ...(input.maxEnvironmentsPerOrganization !== undefined ? { maxEnvironmentsPerOrganization: input.maxEnvironmentsPerOrganization } : {}) };
  const capacity = needsSlot ? await environmentCapacityBlock(tx, environmentId, limits) : null;
  if (capacity === 'host') {
    throw new ControlError('ENVIRONMENT_CAPACITY', `${input.maxRunningEnvironments} environments are already running on this host. Stop one first.`, { reason: 'capacity', limit: 'host', max: input.maxRunningEnvironments });
  }
  if (capacity === 'organization') {
    const max = input.maxEnvironmentsPerOrganization ?? input.maxRunningEnvironments;
    throw new ControlError('ENVIRONMENT_CAPACITY', `Your organization already runs ${max} environments, its limit. Stop one first.`, { reason: 'capacity', limit: 'organization', max });
  }
  const now = new Date();
  // Production deploys follow the current policy (A-14); start is held by a freeze or window too (A-11).
  let status: 'queued' | 'waiting' | 'awaiting_approval' = 'queued';
  let notBefore: Date | null = null;
  let approvalPayload: ProductionReleasePayload | null = null;
  if (production && input.action === 'deploy' && releaseId) {
    const scope = await releaseScope(tx, releaseId);
    const needed = approvalNeeded(policy.productionApproval, { openBlocking: scope.openBlockingIds.length, otherRisk: scope.otherRiskCount });
    if (needed.needed) {
      status = 'awaiting_approval';
      const report = await tx.releaseReport.findFirst({ where: { releaseId }, orderBy: { version: 'desc' }, select: { id: true, version: true } });
      approvalPayload = await buildProductionPayload(tx, {
        releaseId,
        askedBecause: needed.askedBecause,
        scope,
        report,
        deployment: { id: '00000000-0000-0000-0000-000000000000', requestedBy: { id: input.userId, name: input.userName } },
        policy: { productionApproval: policy.productionApproval, approverRole: policy.approverRole, separationOfDuties: policy.separationOfDuties },
      });
    }
  }
  if (status === 'queued' && production && (input.action === 'deploy' || input.action === 'start')) {
    const gate = productionGate(policy, now);
    if (!gate.open) {
      status = 'waiting';
      notBefore = gate.notBefore;
    }
  }
  const deployment = await tx.deployment.create({
    data: {
      organizationId: input.organizationId,
      projectId,
      environmentId,
      releaseId: input.action === 'stop' ? null : releaseId,
      fromReleaseId: env.currentReleaseId,
      action: input.action,
      trigger: 'manual',
      status: status === 'awaiting_approval' ? 'queued' : status,
      requestedById: input.userId,
      reason: input.reason ?? null,
      notBefore,
    },
    select: { id: true },
  });
  let approvalId: string | null = null;
  if (status === 'awaiting_approval' && approvalPayload) {
    const approval = await tx.approval.create({
      data: {
        organizationId: input.organizationId,
        kind: 'production_release',
        subjectType: 'deployment',
        subjectId: deployment.id,
        projectId,
        payload: { ...approvalPayload, deploymentId: deployment.id } as unknown as Prisma.InputJsonObject,
      },
      select: { id: true },
    });
    approvalId = approval.id;
    await tx.deployment.update({ where: { id: deployment.id }, data: { status: 'awaiting_approval', approvalId } });
  } else {
    if (status === 'queued' && needsSlot) await reserveEnvironmentSlot(tx, environmentId, limits);
    await enqueueDeployJob(tx, {
      organizationId: input.organizationId,
      projectId,
      deploymentId: deployment.id,
      queue: input.deployQueue ?? DEPLOYMENTS_QUEUE,
      runAfter: status === 'waiting' ? (notBefore ?? new Date(now.getTime() + 60 * 60_000)) : now,
    });
  }
  const project = await tx.project.findUniqueOrThrow({ where: { id: projectId }, select: { name: true } });
  return { changed: true, deploymentId: deployment.id, projectId, projectName: project.name, environmentId, environmentName: env.name, status, approvalId };
}

/** POST /deployments/:id/cancel (REQ-78): only a request that has not started; repeating is a no-op. */
export async function cancelDeployment(
  tx: Tx,
  input: { organizationId: string; deploymentId: string },
): Promise<ControlResult & { projectId: string; environmentId: string; action: string }> {
  const ref = await tx.deployment.findFirst({ where: { id: input.deploymentId, organizationId: input.organizationId }, select: { projectId: true, environmentId: true } });
  if (!ref) throw notFound('Deployment');
  await lockOrganizationRow(tx, input.organizationId);
  await lockedProject(tx, input.organizationId, ref.projectId);
  const [row] = await tx.$queryRaw<{ status: string; action: string }[]>`SELECT status::text AS status, action::text AS action FROM "Deployment" WHERE id = ${input.deploymentId}::uuid FOR NO KEY UPDATE`;
  const base = { projectId: ref.projectId, environmentId: ref.environmentId, action: row?.action ?? 'deploy' };
  if (row?.status === 'cancelled') return { changed: false, ...base };
  if (row?.status === 'running') throw new ControlError('CONFLICT', 'This operation is running and cannot be cancelled.', { reason: 'deployment_running' });
  if (!row || !['awaiting_approval', 'waiting', 'queued'].includes(row.status)) {
    throw new ControlError('CONFLICT', 'This deployment has already finished.', { reason: 'deployment_finished', status: row?.status ?? null });
  }
  await cancelWaitingDeployment(tx, input.deploymentId, new Date());
  return { changed: true, ...base };
}

/** REQ-14: settings side effects of a release policy change (the caller holds the organization lock). */
export async function onReleasePolicyChanged(tx: Tx, input: { organizationId: string; freezeOrWindowsChanged: boolean }): Promise<number> {
  return input.freezeOrWindowsChanged ? makeWaitingProductionJobsDue(tx, input.organizationId) : 0;
}

export { productionDecisionBlock, productionDecisionBlocks, readReleasePolicyOf, releaseScope, stricterApproverRole } from './delivery-rules.ts';

export { budgetState, effectiveDailyLimit, orgLimitReached } from './budget.ts';
export { orgSpentTodayUsd, spentTodayUsd } from './queue.ts';
export { TaskConflictError } from './workflow.ts';
