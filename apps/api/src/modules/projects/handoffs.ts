import type { PrismaClient } from '@aico/database';
import { HANDOFFS_LIMIT, type ArtifactRefDto, type HandoffListResponse } from '@aico/shared';
import { notFound } from '../../lib/errors.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { agentRefSelect, toAgentRef } from './mappers.ts';

/**
 * GET /projects/:id/handoffs (REQ-24): every task as one handoff from → to, in creation order (root first), with the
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
      take: HANDOFFS_LIMIT + 1,
      select: {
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
    // The latest attempt per task.
    prisma.agentRun.findMany({ where, orderBy: [{ taskId: 'asc' }, { attempt: 'desc' }], distinct: ['taskId'], select: { id: true, taskId: true, attempt: true, status: true } }),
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
    items: tasks.slice(0, HANDOFFS_LIMIT).map((task) => {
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
