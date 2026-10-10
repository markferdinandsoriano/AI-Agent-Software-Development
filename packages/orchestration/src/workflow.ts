import type { RuntimeEvent } from '@aico/agent-runtime';
import type { Prisma, TaskStatus } from '@aico/database';
import { capEventPayload } from '@aico/observability';
import {
  AUDIT_ACTIONS,
  type AgentEventType,
  type AgentSuspendedReason,
  type CeoDelegationOutput,
  TASK_MAX_ATTEMPTS,
  type TaskBlockedReason,
  taskIdempotencyKey,
} from '@aico/shared';
import { planDelegations } from './delegation.ts';
import { deriveProjectStatus } from './project-status.ts';
import { lockAgentRow } from './queue.ts';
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

/**
 * Budget enforcement suspends the agent: disabled, with a reason, audited with a null (system) actor.
 * An admin re-enabling the agent clears it. Already-suspended agents are left alone (one audit row).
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

export async function enqueueTaskJob(tx: Tx, input: { organizationId: string; taskId: string; queue: string }): Promise<void> {
  await tx.job.create({
    data: {
      organizationId: input.organizationId,
      queue: input.queue,
      kind: 'run_task',
      payload: { taskId: input.taskId },
      idempotencyKey: taskIdempotencyKey(input.taskId),
      maxAttempts: TASK_MAX_ATTEMPTS,
    },
  });
}

/**
 * Creates the CEO's delegations as child tasks. The orchestrator assigns agents (never the model): the oldest
 * eligible Business Analyst of the same organization, or a blocked task when the role cannot run yet.
 */
export async function createDelegatedTasks(
  tx: Tx,
  input: { organizationId: string; projectId: string; parentTaskId: string; ceoAgentId: string; output: CeoDelegationOutput },
): Promise<void> {
  if (input.output.delegations.length === 0) return;
  const ba = await tx.agent.findFirst({
    where: { organizationId: input.organizationId, role: 'BUSINESS_ANALYST', enabled: true, archivedAt: null, suspendedAt: null },
    orderBy: { id: 'asc' },
    select: { id: true },
  });
  const plan = planDelegations(input.output.delegations, { businessAnalystAgentId: ba?.id ?? null });
  const idByKey = new Map<string, string>();
  for (const planned of plan) {
    const task = await tx.task.create({
      data: {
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
        status: planned.status,
        blockedReason: planned.blockedReason,
        outputSchemaId: planned.outputSchemaId,
        maxAttempts: TASK_MAX_ATTEMPTS,
        ...(planned.status === 'blocked' ? { finishedAt: new Date() } : {}),
      },
      select: { id: true },
    });
    idByKey.set(planned.key, task.id);
  }
  // Keys were validated by the output schema (unique, known, acyclic), so every lookup resolves.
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
}

const UNSATISFIABLE: readonly TaskStatus[] = ['failed', 'blocked', 'cancelled'];

/**
 * Moves pending tasks forward after any task becomes terminal: all dependencies succeeded → queued with a job;
 * any dependency failed/blocked/cancelled → blocked (repeated until nothing changes). Then derives the project
 * status. The caller holds the project lock.
 */
export async function resolveProject(tx: Tx, input: { projectId: string; queue: string }): Promise<void> {
  for (let round = 0; round < 50; round++) {
    const pending = await tx.task.findMany({
      where: { projectId: input.projectId, status: 'pending' },
      select: { id: true, organizationId: true, dependencies: { select: { dependsOn: { select: { status: true } } } } },
    });
    let changed = false;
    for (const task of pending) {
      const statuses = task.dependencies.map((d) => d.dependsOn.status);
      if (statuses.some((s) => UNSATISFIABLE.includes(s))) {
        await blockTask(tx, task.id, 'pending', 'dependency_not_satisfiable');
        changed = true;
      } else if (statuses.every((s) => s === 'succeeded')) {
        await transitionTask(tx, task.id, 'pending', 'queued');
        await enqueueTaskJob(tx, { organizationId: task.organizationId, taskId: task.id, queue: input.queue });
        changed = true;
      }
    }
    if (!changed) break;
  }

  const tasks = await tx.task.findMany({ where: { projectId: input.projectId }, select: { status: true, blockedReason: true } });
  const status = deriveProjectStatus(tasks);
  if (status !== 'active') {
    await tx.project.updateMany({
      where: { id: input.projectId, status: 'active' },
      data: { status, completedAt: new Date() },
    });
  }
}
