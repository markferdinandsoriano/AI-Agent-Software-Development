import type { RateLimitInfo, RuntimeEvent } from '@aico/agent-runtime';
import type { Prisma, ProjectStatus, TaskStatus } from '@aico/database';
import { capEventPayload } from '@aico/observability';
import {
  AUDIT_ACTIONS,
  type AgentEventType,
  type AgentRole,
  type AgentSuspendedReason,
  blockedReasonForRole,
  type CeoDelegationOutput,
  type EngineeringLeadTechnicalPlanOutput,
  isCodingRole,
  isEngineeringRunnableRole,
  LATER_PHASE_BLOCKED_REASONS,
  type LiveEventType,
  type ProjectPlanPayload,
  ROLE_OUTPUT_SCHEMA_IDS,
  RUNNABLE_AGENT_ROLES,
  TASK_MAX_ATTEMPTS,
  type TaskBlockedReason,
  taskIdempotencyKey,
  TEST_PLAN_TASK_KEY,
  type TechnicalPlanPayload,
  DEFAULT_RELEASE_POLICY,
  RELEASE_TASK_KEY,
  releasePolicySchema,
} from '@aico/shared';
import { planDelegations } from './delegation.ts';
import { deriveProjectStatus } from './project-status.ts';
import { lockAgentRow, PAUSED_JOB_DEFER_MS } from './queue.ts';
import { assertTaskTransition } from './state-machine.ts';

type Tx = Prisma.TransactionClient;

export class TaskConflictError extends Error {
  constructor(taskId: string, from: TaskStatus) {
    super(`Task ${taskId} is no longer ${from}`);
    this.name = 'TaskConflictError';
  }
}

/**
 * The only way task status changes: checked against the state machine and conditional on the current status,
 * so a concurrent change rolls the transaction back instead of being overwritten.
 */
export async function transitionTask(
  tx: Tx,
  taskId: string,
  from: TaskStatus,
  to: TaskStatus,
  data: Omit<Prisma.TaskUpdateManyMutationInput, 'status'> = {},
): Promise<void> {
  assertTaskTransition(from, to);
  const terminal = to === 'succeeded' || to === 'failed' || to === 'blocked' || to === 'cancelled';
  const { count } = await tx.task.updateMany({
    where: { id: taskId, status: from },
    data: { ...data, status: to, ...(terminal ? { finishedAt: new Date() } : {}) },
  });
  if (count !== 1) throw new TaskConflictError(taskId, from);
  if (to === 'failed') await closeFailedTaskGate(tx, taskId);
}

/**
 * A task that fails for good (any path: completion, the reaper's last attempt, a rejected gate) leaves no pull request
 * open and no quality gate pending, in the same transaction: an open pull request (one awaiting its decision included)
 * closes `run_failed`, which makes its open non-audit defects obsolete (database trigger, REQ-43); a pending
 * `quality_gate` approval is cancelled. A pull request already closed for a more precise reason keeps it.
 */
async function closeFailedTaskGate(tx: Tx, taskId: string): Promise<void> {
  const now = new Date();
  await tx.pullRequest.updateMany({ where: { taskId, status: 'open' }, data: { status: 'closed', closedReason: 'run_failed', closedAt: now, phase: null } });
  // Phase 6 (S-13): a release task that fails for good leaves no production decision pending either.
  await tx.approval.updateMany({
    where: { kind: { in: ['quality_gate', 'production_release'] }, subjectType: 'task', subjectId: taskId, status: 'pending' },
    data: { status: 'cancelled', decidedAt: now },
  });
}

export function blockTask(tx: Tx, taskId: string, from: TaskStatus, reason: TaskBlockedReason, data: Prisma.TaskUpdateManyMutationInput = {}) {
  return transitionTask(tx, taskId, from, 'blocked', { ...data, blockedReason: reason });
}

export interface EventContext {
  organizationId: string;
  runId: string;
  traceId: string;
}

export async function writeEvents(
  tx: Tx,
  ctx: EventContext,
  events: readonly { type: AgentEventType; payload: Record<string, unknown>; at?: string }[],
): Promise<void> {
  if (events.length === 0) return;
  await tx.agentEvent.createMany({
    data: events.map((event) => ({
      organizationId: ctx.organizationId,
      runId: ctx.runId,
      traceId: ctx.traceId,
      type: event.type,
      payload: capEventPayload(event.payload) as Prisma.InputJsonObject,
      ...(event.at ? { createdAt: new Date(event.at) } : {}),
    })),
  });
}

export function runtimeEvents(events: readonly RuntimeEvent[]) {
  return events.map((event) => ({ type: event.type, payload: event.payload, at: event.at }));
}

/** Phase 7 (REQ-45): what a `deferred` run row stores about its deferral (the provider is the run's own). */
export function deferralFields(deferral: Pick<RateLimitInfo, 'window' | 'resetsAt'>): { deferralWindow: string | null; deferralResetsAt: Date | null } {
  return { deferralWindow: deferral.window, deferralResetsAt: deferral.resetsAt };
}

/**
 * A run over the agent's tokens-per-run limit suspends the agent: disabled, with a reason, audited with a null (system)
 * actor. An admin re-enabling the agent clears it. Already-suspended agents are left alone (one audit row).
 */
export async function suspendAgent(
  tx: Tx,
  input: { organizationId: string; agentId: string; reason: AgentSuspendedReason; runId: string; projectId: string },
): Promise<void> {
  await lockAgentRow(tx, input.agentId);
  const agent = await tx.agent.findUniqueOrThrow({ where: { id: input.agentId }, select: { name: true, role: true, suspendedAt: true } });
  if (agent.suspendedAt) return;
  await tx.agent.update({
    where: { id: input.agentId },
    data: { enabled: false, suspendedAt: new Date(), suspendedReason: input.reason },
  });
  await tx.auditLog.create({
    data: {
      organizationId: input.organizationId,
      actorUserId: null,
      action: AUDIT_ACTIONS.AGENT_SUSPENDED,
      targetType: 'agent',
      targetId: input.agentId,
      metadata: { name: agent.name, role: agent.role, reason: input.reason, runId: input.runId, projectId: input.projectId },
    },
  });
}

/**
 * Puts a task's single job (key `task:<taskId>`, invariant 4) in line now: created on first enqueue, reset on a
 * later one (an admin retry reuses the same row and key, C-4).
 */
export async function enqueueTaskJob(
  tx: Tx,
  input: { organizationId: string; taskId: string; queue: string; delayMs?: number; projectId?: string },
): Promise<void> {
  // Phase 6 (REQ-9): every job carries its project for the fair claim.
  const projectId = input.projectId ?? (await tx.task.findUniqueOrThrow({ where: { id: input.taskId }, select: { projectId: true } })).projectId;
  const runAfter = new Date(Date.now() + (input.delayMs ?? 0));
  const reset = {
    status: 'queued' as const,
    attempts: 0,
    maxAttempts: TASK_MAX_ATTEMPTS,
    runAfter,
    lastError: null,
    leaseToken: null,
    leasedBy: null,
    leaseExpiresAt: null,
  };
  await tx.job.upsert({
    where: { idempotencyKey: taskIdempotencyKey(input.taskId) },
    create: {
      organizationId: input.organizationId,
      queue: input.queue,
      kind: 'run_task',
      payload: { taskId: input.taskId },
      idempotencyKey: taskIdempotencyKey(input.taskId),
      maxAttempts: TASK_MAX_ATTEMPTS,
      runAfter,
      projectId,
    },
    update: { ...reset, projectId },
  });
}

/**
 * Creates the CEO's delegations as child tasks, in bulk (one statement for tasks, one for dependencies). The
 * orchestrator assigns agents (never the model): per runnable role, the oldest eligible agent of that role in the
 * same organization; a blocked task when the role cannot run yet (REQ-7). Dependencies are the CEO's merged with
 * the planning precedence BA → PM → ENGINEERING_LEAD (REQ-6), and the approval payload shows the merged edges (REQ-8). When the organization requires plan approval and at least one
 * delegation can run, runnable tasks wait as `awaiting_approval` behind one pending `project_plan` approval
 * (REQ-10, A-10).
 */
export async function createDelegatedTasks(
  tx: Tx,
  input: { organizationId: string; projectId: string; parentTaskId: string; ceoAgentId: string; output: CeoDelegationOutput },
): Promise<{ approvalId: string | null }> {
  if (input.output.delegations.length === 0) return { approvalId: null };
  const roles = [...new Set(input.output.delegations.map((d) => d.role))].filter((role) => RUNNABLE_AGENT_ROLES.includes(role));
  // Sequential: one transaction client runs one query at a time (pg@9 removes the queueing).
  const agents =
    roles.length === 0
      ? []
      : await tx.agent.findMany({
          where: { organizationId: input.organizationId, role: { in: roles }, enabled: true, archivedAt: null, suspendedAt: null },
          orderBy: { id: 'asc' },
          select: { id: true, role: true },
        });
  const organization = await tx.organization.findUniqueOrThrow({ where: { id: input.organizationId }, select: { requirePlanApproval: true } });
  const eligible: Partial<Record<AgentRole, string>> = {};
  for (const agent of agents) eligible[agent.role] ??= agent.id;
  const plan = planDelegations(input.output.delegations, eligible);
  const holdForApproval = organization.requirePlanApproval && plan.some((planned) => planned.status === 'pending');
  const now = new Date();
  const rows = await tx.task.createManyAndReturn({
    data: plan.map((planned) => ({
      organizationId: input.organizationId,
      projectId: input.projectId,
      parentTaskId: input.parentTaskId,
      title: planned.title,
      objective: planned.objective,
      acceptanceCriteria: planned.acceptanceCriteria,
      assigneeRole: planned.role,
      assigneeAgentId: planned.assigneeAgentId,
      createdByAgentId: input.ceoAgentId,
      delegationKey: planned.key,
      status: holdForApproval && planned.status === 'pending' ? ('awaiting_approval' as const) : planned.status,
      blockedReason: planned.blockedReason,
      outputSchemaId: planned.outputSchemaId,
      maxAttempts: TASK_MAX_ATTEMPTS,
      ...(planned.status === 'blocked' ? { finishedAt: now } : {}),
    })),
    select: { id: true, delegationKey: true },
  });
  const idByKey = new Map(rows.map((row) => [row.delegationKey, row.id]));
  // Keys were validated by the output schema and the plan rules (unique, known, acyclic after the merge), so every
  // lookup resolves.
  const idFor = (key: string): string => {
    const id = idByKey.get(key);
    if (!id) throw new Error(`Unknown delegation key ${key}`);
    return id;
  };
  // Deduplicated defensively: a repeated key would violate unique(taskId, dependsOnTaskId) and roll back the
  // whole completion transaction, losing the paid run's cost records.
  const dependencies = plan.flatMap((planned) =>
    [...new Set(planned.dependsOn)].map((key) => ({
      organizationId: input.organizationId,
      taskId: idFor(planned.key),
      dependsOnTaskId: idFor(key),
    })),
  );
  if (dependencies.length > 0) await tx.taskDependency.createMany({ data: dependencies });
  if (!holdForApproval) return { approvalId: null };

  const payload: ProjectPlanPayload = {
    summary: input.output.summary,
    tasks: plan.map((planned) => ({
      taskId: idFor(planned.key),
      key: planned.key,
      title: planned.title,
      role: planned.role,
      objective: planned.objective,
      acceptanceCriteria: planned.acceptanceCriteria,
      dependsOn: planned.dependsOn,
      runnable: planned.status === 'pending',
    })),
  };
  const approval = await tx.approval.create({
    data: {
      organizationId: input.organizationId,
      kind: 'project_plan',
      subjectType: 'project',
      subjectId: input.projectId,
      projectId: input.projectId,
      payload: payload as unknown as Prisma.InputJsonObject,
    },
    select: { id: true },
  });
  return { approvalId: approval.id };
}

/** The orchestrator-added test plan task (Phase 5, REQ-10): written before any coding starts. */
const TEST_PLAN_TASK = {
  title: 'Plan the tests',
  objective: 'Write the test plan for the technical plan: test cases traced to requirement and story ids and to the engineering tasks that must cover them.',
  acceptanceCriteria: ['Every coding task has at least one test case.', 'Every test case traces to a requirement or story id of the input documents.'],
};

/** The orchestrator-added release task (Phase 6, REQ-17): its run is the release pipeline (no model call). */
export const RELEASE_TASK = {
  title: 'Release the project',
  objective:
    'Release the merged work: cut a release candidate from main, rerun the checks, build the release image, verify it on staging (health, platform probes, smoke tests, security and QA reviews) and promote it to production under the release policy.',
  acceptanceCriteria: ['Every engineering task merged', 'The release passed its staging verification', 'Production serves the release'],
};

/** `release`, or `release-2`, `-3`, … when the plan already uses the key. */
export function releaseTaskKey(used: ReadonlySet<string>): string {
  if (!used.has(RELEASE_TASK_KEY)) return RELEASE_TASK_KEY;
  for (let n = 2; ; n++) if (!used.has(`${RELEASE_TASK_KEY}-${n}`)) return `${RELEASE_TASK_KEY}-${n}`;
}

/** The organization's release policy, Zod-validated (a malformed row reads as the default). */
export async function readReleasePolicy(tx: Tx, organizationId: string) {
  const organization = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { releasePolicy: true } });
  return releasePolicySchema.safeParse(organization.releasePolicy).data ?? DEFAULT_RELEASE_POLICY;
}

/** `qa-test-plan`, or `qa-test-plan-2`, `-3`, … when the plan already uses the key. */
export function testPlanTaskKey(used: ReadonlySet<string>): string {
  if (!used.has(TEST_PLAN_TASK_KEY)) return TEST_PLAN_TASK_KEY;
  for (let n = 2; ; n++) if (!used.has(`${TEST_PLAN_TASK_KEY}-${n}`)) return `${TEST_PLAN_TASK_KEY}-${n}`;
}

/**
 * Creates the Eng Lead's engineering tasks (Phase 4 REQ-9) as children of its task, in one statement, with their
 * dependency edges in a second. Every task gets the oldest eligible agent of its role and its output schema; without
 * one it is blocked `no_eligible_agent`. Phase 5 (REQ-10): one QA task `qa-test-plan` (`qa.test_plan`, no estimate,
 * `createdByAgentId` null) is added, and every FRONTEND, BACKEND, SECURITY and QA task depends on it. When the
 * organization requires plan approval and at least one task can run, the runnable tasks wait as `awaiting_approval`
 * behind one pending `technical_plan` approval whose payload lists every task (A-2); otherwise they are `pending`.
 */
export async function createEngineeringTasks(
  tx: Tx,
  input: {
    organizationId: string;
    projectId: string;
    parentTaskId: string;
    engineeringLeadAgentId: string;
    output: EngineeringLeadTechnicalPlanOutput;
    /** The technical_plan artifact just stored for this output. */
    technicalPlanArtifactId: string;
  },
): Promise<{ taskIds: string[]; approvalId: string | null }> {
  const planned0 = input.output.engineeringTasks;
  if (planned0.length === 0) return { taskIds: [], approvalId: null };
  // REQ-10: the test plan task, and an edge to it from every coding task (UI_UX does not depend on it).
  const testPlanKey = testPlanTaskKey(new Set(planned0.map((t) => t.key)));
  const tasks = [
    {
      key: testPlanKey,
      role: 'QA' as const,
      title: TEST_PLAN_TASK.title,
      objective: TEST_PLAN_TASK.objective,
      acceptanceCriteria: TEST_PLAN_TASK.acceptanceCriteria,
      traceIds: [] as string[],
      estimate: null,
      dependsOn: [] as string[],
      testPlan: true,
    },
    ...planned0.map((t) => ({ ...t, testPlan: false, dependsOn: isCodingRole(t.role) ? [...t.dependsOn, testPlanKey] : [...t.dependsOn] })),
  ];
  const roles = [...new Set(tasks.map((t) => t.role))].filter(isEngineeringRunnableRole);
  // Sequential: one transaction client runs one query at a time (pg@9 removes the queueing).
  const agents =
    roles.length === 0
      ? []
      : await tx.agent.findMany({
          where: { organizationId: input.organizationId, role: { in: roles }, enabled: true, archivedAt: null, suspendedAt: null },
          orderBy: { id: 'asc' },
          select: { id: true, role: true, name: true },
        });
  const organization = await tx.organization.findUniqueOrThrow({ where: { id: input.organizationId }, select: { requirePlanApproval: true } });
  const lead = await tx.agent.findUniqueOrThrow({ where: { id: input.engineeringLeadAgentId }, select: { id: true, name: true } });
  const eligible = new Map<AgentRole, { id: string; name: string }>();
  for (const agent of agents) if (!eligible.has(agent.role)) eligible.set(agent.role, { id: agent.id, name: agent.name });
  const planned = tasks.map((task) => {
    const later = blockedReasonForRole(task.role);
    const agent = isEngineeringRunnableRole(task.role) ? (eligible.get(task.role) ?? null) : null;
    const runnable = later === null && agent !== null;
    return { task, agent, runnable, blockedReason: later ?? (agent ? null : ('no_eligible_agent' as const)) };
  });
  const holdForApproval = organization.requirePlanApproval && planned.some((p) => p.runnable);
  const now = new Date();
  const rows = await tx.task.createManyAndReturn({
    data: planned.map(({ task, agent, runnable, blockedReason }) => ({
      organizationId: input.organizationId,
      projectId: input.projectId,
      parentTaskId: input.parentTaskId,
      title: task.title,
      objective: task.objective,
      acceptanceCriteria: task.acceptanceCriteria,
      assigneeRole: task.role,
      assigneeAgentId: agent?.id ?? null,
      // The test plan task is the orchestrator's, not the Eng Lead's (REQ-10).
      createdByAgentId: task.testPlan ? null : input.engineeringLeadAgentId,
      delegationKey: task.key,
      status: runnable ? (holdForApproval ? ('awaiting_approval' as const) : ('pending' as const)) : ('blocked' as const),
      blockedReason: runnable ? null : blockedReason,
      outputSchemaId: task.testPlan ? 'qa.test_plan' : isEngineeringRunnableRole(task.role) ? ROLE_OUTPUT_SCHEMA_IDS[task.role] : null,
      traceIds: task.traceIds,
      estimate: task.estimate,
      maxAttempts: TASK_MAX_ATTEMPTS,
      ...(runnable ? {} : { finishedAt: now }),
    })),
    select: { id: true, delegationKey: true },
  });
  const idByKey = new Map(rows.map((row) => [row.delegationKey, row.id]));
  const idFor = (key: string): string => {
    const id = idByKey.get(key);
    if (!id) throw new Error(`Unknown engineering task key ${key}`);
    return id;
  };
  // The schema rejected unknown, duplicate and cyclic dependencies; deduplicated defensively anyway.
  const dependencies = tasks.flatMap((task) =>
    [...new Set(task.dependsOn)].map((key) => ({ organizationId: input.organizationId, taskId: idFor(task.key), dependsOnTaskId: idFor(key) })),
  );
  if (dependencies.length > 0) await tx.taskDependency.createMany({ data: dependencies });
  const taskIds = rows.map((row) => row.id);
  // Phase 6 (REQ-17): with the release policy on and at least one coding task, the release task depends on every task
  // of the plan (the project completes only when its release reaches production).
  const releasePolicy = await readReleasePolicy(tx, input.organizationId);
  const release =
    releasePolicy.enabled && planned0.some((t) => isCodingRole(t.role))
      ? await tx.task.create({
          data: {
            organizationId: input.organizationId,
            projectId: input.projectId,
            parentTaskId: input.parentTaskId,
            kind: 'release',
            title: RELEASE_TASK.title,
            objective: RELEASE_TASK.objective,
            acceptanceCriteria: RELEASE_TASK.acceptanceCriteria,
            assigneeRole: 'ENGINEERING_LEAD',
            assigneeAgentId: input.engineeringLeadAgentId,
            createdByAgentId: null,
            delegationKey: releaseTaskKey(new Set(tasks.map((t) => t.key))),
            status: holdForApproval ? 'awaiting_approval' : 'pending',
            outputSchemaId: null,
            maxAttempts: TASK_MAX_ATTEMPTS,
          },
          select: { id: true, delegationKey: true },
        })
      : null;
  if (release) {
    await tx.taskDependency.createMany({ data: rows.map((row) => ({ organizationId: input.organizationId, taskId: release.id, dependsOnTaskId: row.id })) });
    taskIds.push(release.id);
  }
  if (!holdForApproval) return { taskIds, approvalId: null };

  const payload: TechnicalPlanPayload = {
    summary: input.output.summary,
    technicalPlanArtifactId: input.technicalPlanArtifactId,
    engineeringLead: { id: lead.id, name: lead.name },
    tasks: [
      ...planned.map(({ task, agent, runnable }) => ({
      taskId: idFor(task.key),
      key: task.key,
      title: task.title,
      kind: 'work' as const,
      role: task.role,
      objective: task.objective,
      acceptanceCriteria: task.acceptanceCriteria,
      dependsOn: task.dependsOn,
      estimate: task.estimate,
      traceIds: task.traceIds,
      runnable,
      agentName: agent?.name ?? null,
    })),
      ...(release
        ? [
            {
              taskId: release.id,
              key: release.delegationKey ?? RELEASE_TASK_KEY,
              title: RELEASE_TASK.title,
              kind: 'release' as const,
              role: 'ENGINEERING_LEAD' as const,
              objective: RELEASE_TASK.objective,
              acceptanceCriteria: RELEASE_TASK.acceptanceCriteria,
              dependsOn: tasks.map((t) => t.key),
              estimate: null,
              traceIds: [],
              runnable: true,
              agentName: lead.name,
            },
          ]
        : []),
    ],
  };
  const approval = await tx.approval.create({
    data: {
      organizationId: input.organizationId,
      kind: 'technical_plan',
      subjectType: 'project',
      subjectId: input.projectId,
      projectId: input.projectId,
      payload: payload as unknown as Prisma.InputJsonObject,
    },
    select: { id: true },
  });
  return { taskIds, approvalId: approval.id };
}

const UNSATISFIABLE: readonly TaskStatus[] = ['failed', 'blocked', 'cancelled'];
const FINALIZABLE: ProjectStatus[] = ['active', 'paused'];

/**
 * A `cancelling` project with no running task becomes `cancelled` (REQ-9). Called wherever that can become true:
 * the cancel itself, the claim, a run's completion and the reaper. The caller holds the project lock.
 */
export async function settleCancellingProject(tx: Tx, projectId: string): Promise<void> {
  const running = await tx.task.count({ where: { projectId, status: 'running' } });
  if (running === 0) {
    await tx.project.updateMany({ where: { id: projectId, status: 'cancelling' }, data: { status: 'cancelled' } });
  }
}

/**
 * Moves pending tasks forward after any task changes: all dependencies succeeded → queued with a job;
 * any dependency failed/blocked/cancelled → blocked (repeated until nothing changes). Then derives the project
 * status. Work of a paused project is still enqueued (the claim defers it, REQ-11); a paused project whose tasks
 * are all terminal finalizes (A-11). A cancelling or cancelled project is never finalized or given new work.
 * The caller holds the project lock.
 */
export async function resolveProject(tx: Tx, input: { projectId: string; queue: string }): Promise<void> {
  const project = await tx.project.findUniqueOrThrow({ where: { id: input.projectId }, select: { status: true } });
  if (project.status === 'cancelling' || project.status === 'cancelled') {
    if (project.status === 'cancelling') await settleCancellingProject(tx, input.projectId);
    return;
  }
  for (let round = 0; round < 50; round++) {
    const pending = await tx.task.findMany({
      where: { projectId: input.projectId, status: 'pending' },
      select: { id: true, organizationId: true, projectId: true, dependencies: { select: { dependsOn: { select: { status: true, blockedReason: true } } } } },
    });
    let changed = false;
    for (const task of pending) {
      const statuses = task.dependencies.map((d) => d.dependsOn.status);
      // REQ-11 (A-4): a dependency that waits for a later phase makes this task wait too; that counts as complete for
      // the project, unlike a failed or otherwise blocked dependency.
      const laterPhase = task.dependencies.some(
        (d) => d.dependsOn.status === 'blocked' && d.dependsOn.blockedReason !== null && LATER_PHASE_BLOCKED_REASONS.includes(d.dependsOn.blockedReason),
      );
      if (laterPhase) {
        await blockTask(tx, task.id, 'pending', 'dependency_not_runnable_until_phase_5');
        changed = true;
      } else if (statuses.some((s) => UNSATISFIABLE.includes(s))) {
        await blockTask(tx, task.id, 'pending', 'dependency_not_satisfiable');
        changed = true;
      } else if (statuses.every((s) => s === 'succeeded')) {
        await transitionTask(tx, task.id, 'pending', 'queued');
        // Work of a paused project waits until resume (which makes it due), so pollers do not churn on it.
        await enqueueTaskJob(tx, {
          organizationId: task.organizationId,
          taskId: task.id,
          projectId: task.projectId,
          queue: input.queue,
          delayMs: project.status === 'paused' ? PAUSED_JOB_DEFER_MS : 0,
        });
        changed = true;
      }
    }
    if (!changed) break;
  }

  const tasks = await tx.task.findMany({ where: { projectId: input.projectId }, select: { status: true, blockedReason: true } });
  const status = deriveProjectStatus(tasks);
  if (status !== 'active') {
    await tx.project.updateMany({
      where: { id: input.projectId, status: { in: FINALIZABLE } },
      data: { status, completedAt: new Date(), pausedAt: null, pausedById: null, pausedReason: null },
    });
  }
}

/**
 * Sends a live event that no status trigger covers. Delivered on commit with the transaction.
 * `$executeRaw`, not `$queryRaw`: the function returns void, which Prisma cannot deserialize (C-12).
 */
export async function notifyLiveEvent(
  tx: Tx,
  fields: { organizationId: string; type: LiveEventType; status?: string; projectId?: string },
): Promise<void> {
  await tx.$executeRaw`SELECT aico_notify_event(${JSON.stringify(fields)}::jsonb)`;
}
