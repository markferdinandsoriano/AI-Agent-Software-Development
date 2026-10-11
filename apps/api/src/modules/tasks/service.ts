import type { Prisma, PrismaClient } from '@aico/database';
import { retryTask } from '@aico/orchestration/control';
import { AUDIT_ACTIONS, type BoardTask, TASK_STATUSES, type TaskListQuery, type TaskListResponse, type TaskStatusCounts } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { runControl } from '../../lib/control.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { agentRefSelect, toAgentRef } from '../projects/mappers.ts';

const boardSelect = {
  id: true,
  projectId: true,
  parentTaskId: true,
  title: true,
  assigneeRole: true,
  status: true,
  blockedReason: true,
  attempts: true,
  maxAttempts: true,
  createdAt: true,
  updatedAt: true,
  finishedAt: true,
  project: { select: { name: true } },
  assignee: { select: agentRefSelect },
} as const;
type BoardRow = Prisma.TaskGetPayload<{ select: typeof boardSelect }>;

function toBoardTask(row: BoardRow): BoardTask {
  return {
    id: row.id,
    projectId: row.projectId,
    projectName: row.project.name,
    parentTaskId: row.parentTaskId,
    title: row.title,
    assigneeRole: row.assigneeRole,
    assignee: row.assignee ? toAgentRef(row.assignee) : null,
    status: row.status,
    blockedReason: row.blockedReason,
    attempts: row.attempts,
    maxAttempts: row.maxAttempts,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    finishedAt: row.finishedAt?.toISOString() ?? null,
  };
}

/** Task Board (REQ-20): newest first, never outputs; counts per status for the same project/agent/role filters. */
export async function listTasks(prisma: PrismaClient, ctx: OrgContext, query: TaskListQuery): Promise<TaskListResponse> {
  const scope: Prisma.TaskWhereInput = {
    organizationId: ctx.organizationId,
    ...(query.projectId ? { projectId: query.projectId } : {}),
    ...(query.assigneeAgentId ? { assigneeAgentId: query.assigneeAgentId } : {}),
    ...(query.assigneeRole ? { assigneeRole: { in: query.assigneeRole } } : {}),
  };
  const [rows, grouped] = await Promise.all([
    prisma.task.findMany({
      where: {
        ...scope,
        ...(query.status ? { status: { in: query.status } } : {}),
        ...(query.cursor ? { id: { lt: query.cursor } } : {}),
      },
      select: boardSelect,
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    }),
    prisma.task.groupBy({ by: ['status'], where: scope, _count: { _all: true } }),
  ]);
  const counts = Object.fromEntries(TASK_STATUSES.map((status) => [status, 0])) as TaskStatusCounts;
  for (const row of grouped) counts[row.status] = row._count._all;
  const page = toPage(rows, query.limit);
  return { items: page.items.map(toBoardTask), nextCursor: page.nextCursor, counts };
}

/** POST /tasks/:id/retry (REQ-14): the orchestration control re-queues the task; audited when it changed. */
export async function retry(
  prisma: PrismaClient,
  ctx: OrgContext,
  taskId: string,
  options: { defaultDailyLimitUsd: string; ip: string | null },
): Promise<BoardTask> {
  return prisma.$transaction(async (tx) => {
    const result = await runControl(() =>
      retryTask(tx, { organizationId: ctx.organizationId, taskId, defaultDailyLimitUsd: options.defaultDailyLimitUsd }),
    );
    const task = await tx.task.findUniqueOrThrow({ where: { id: taskId }, select: boardSelect });
    if (result.changed) {
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.TASK_RETRIED,
        targetType: 'task',
        targetId: taskId,
        metadata: {
          projectId: result.projectId,
          projectName: task.project.name,
          taskTitle: task.title,
          from: result.from,
          to: task.status,
          projectReopened: result.projectReopened,
          reopenedTaskIds: result.reopenedTaskIds,
        },
        ip: options.ip,
      });
    }
    return toBoardTask(task);
  });
}
