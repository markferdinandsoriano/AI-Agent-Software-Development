import type { PrismaClient } from '@aico/database';
import { HANDOFFS_LIMIT, type ArtifactRefDto, type HandoffListResponse } from '@aico/shared';
import { notFound } from '../../lib/errors.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { agentRefSelect, toAgentRef } from './mappers.ts';

/** At most this many tasks are read to order a project's timeline (REQ-6 bounds a project to 51). */
const HANDOFF_TASKS_READ_LIMIT = 1000;

interface OrderableTask {
  id: string;
  parentTaskId: string | null;
  createdAt: Date;
  dependencies: { dependsOnTaskId: string }[];
}

/**
 * Execution order (Q-1): a task comes after its parent (root first; engineering tasks after the Eng Lead) and after
 * every task it depends on; ties by creation time, then id. Kahn's algorithm; anything left by a cycle (the
 * orchestrator rejects cyclic plans) is appended in creation order.
 */
export function orderHandoffTasks<T extends OrderableTask>(tasks: readonly T[]): T[] {
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const blockers = new Map<string, Set<string>>();
  const dependents = new Map<string, string[]>();
  for (const task of tasks) {
    const before = new Set<string>();
    if (task.parentTaskId && byId.has(task.parentTaskId)) before.add(task.parentTaskId);
    for (const dependency of task.dependencies) if (byId.has(dependency.dependsOnTaskId)) before.add(dependency.dependsOnTaskId);
    blockers.set(task.id, before);
    for (const id of before) dependents.set(id, [...(dependents.get(id) ?? []), task.id]);
  }
  const compare = (a: T, b: T) => a.createdAt.getTime() - b.createdAt.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  const ready = tasks.filter((task) => blockers.get(task.id)?.size === 0);
  const ordered: T[] = [];
  while (ready.length > 0) {
    ready.sort(compare);
    const next = ready.shift() as T;
    ordered.push(next);
    for (const id of dependents.get(next.id) ?? []) {
      const remaining = blockers.get(id);
      remaining?.delete(next.id);
      if (remaining?.size === 0) ready.push(byId.get(id) as T);
    }
  }
  const placed = new Set(ordered.map((task) => task.id));
  return [...ordered, ...tasks.filter((task) => !placed.has(task.id)).sort(compare)];
}

/**
 * GET /projects/:id/handoffs (REQ-24): every task as one handoff from → to, in execution order (root first), with the
 * artifacts it was given and produced and its latest run. Bounded: the project lookup plus three queries.
 */
export async function listHandoffs(prisma: PrismaClient, ctx: OrgContext, projectId: string): Promise<HandoffListResponse> {
  const project = await prisma.project.findFirst({
    where: { id: projectId, organizationId: ctx.organizationId },
    select: { id: true, createdBy: { select: { id: true, name: true } } },
  });
  if (!project) throw notFound('Project');
  const where = { projectId, organizationId: ctx.organizationId };
  const [tasks, artifacts, runs] = await Promise.all([
    prisma.task.findMany({
      where,
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
      take: HANDOFF_TASKS_READ_LIMIT,
      select: {
        dependencies: { select: { dependsOnTaskId: true } },
        id: true,
        parentTaskId: true,
        title: true,
        status: true,
        blockedReason: true,
        delegationKey: true,
        createdAt: true,
        objective: true,
        assigneeRole: true,
        artifactInputIds: true,
        assignee: { select: agentRefSelect },
        createdByAgent: { select: agentRefSelect },
      },
    }),
    prisma.artifact.findMany({ where, select: { id: true, kind: true, version: true, title: true, taskId: true }, orderBy: [{ taskId: 'asc' }, { version: 'asc' }] }),
    // The latest attempt per task: top-level runs only, review runs share their coding run's attempt (REQ-55).
    prisma.agentRun.findMany({
      where: { ...where, parentRunId: null },
      orderBy: [{ taskId: 'asc' }, { attempt: 'desc' }],
      distinct: ['taskId'],
      select: { id: true, taskId: true, attempt: true, status: true },
    }),
  ]);
  const toRef = (a: (typeof artifacts)[number]): ArtifactRefDto => ({ id: a.id, kind: a.kind, version: a.version, title: a.title });
  const byId = new Map(artifacts.map((a) => [a.id, a]));
  const outByTask = new Map<string, ArtifactRefDto[]>();
  for (const artifact of artifacts) outByTask.set(artifact.taskId, [...(outByTask.get(artifact.taskId) ?? []), toRef(artifact)]);
  const runByTask = new Map(runs.map((run) => [run.taskId, run]));
  const truncated = tasks.length > HANDOFFS_LIMIT;
  return {
    projectId,
    truncated,
    items: orderHandoffTasks(tasks).slice(0, HANDOFFS_LIMIT).map((task) => {
      const run = runByTask.get(task.id);
      return {
        task: {
          id: task.id,
          parentTaskId: task.parentTaskId,
          title: task.title,
          status: task.status,
          blockedReason: task.blockedReason,
          delegationKey: task.delegationKey,
          createdAt: task.createdAt.toISOString(),
        },
        from: task.createdByAgent
          ? { kind: 'agent' as const, role: task.createdByAgent.role, agent: toAgentRef(task.createdByAgent), user: null }
          : { kind: 'owner' as const, role: null, agent: null, user: project.createdBy },
        to: { role: task.assigneeRole, agent: task.assignee ? toAgentRef(task.assignee) : null },
        objective: task.objective,
        artifactsIn: task.artifactInputIds.flatMap((id) => {
          const artifact = byId.get(id);
          return artifact ? [toRef(artifact)] : [];
        }),
        latestRun: run ? { id: run.id, attempt: run.attempt, status: run.status } : null,
        artifactsOut: outByTask.get(task.id) ?? [],
      };
    }),
  };
}
