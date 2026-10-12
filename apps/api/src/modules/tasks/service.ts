import type { Prisma, PrismaClient } from '@aico/database';
import { retryTask } from '@aico/orchestration/control';
import {
  type ApprovalKind,
  AUDIT_ACTIONS,
  type BoardTask,
  isCodingRole,
  type RetryTaskResponse,
  TASK_STATUSES,
  type TaskListQuery,
  type TaskListResponse,
  type TaskStatusCounts,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { runControl } from '../../lib/control.ts';
import { toPage } from '../../lib/pagination.ts';
import { readAll } from '../../lib/queries.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { loadExhaustion, taskWaitingFor } from '../../lib/usage-windows.ts';
import { agentRefSelect, toAgentRef } from '../projects/mappers.ts';
import { latestTaskReleases } from '../releases/task-release.ts';
import { pendingApprovalKinds, taskPullRequests } from '../repositories/pull-requests.ts';

const boardSelect = {
  id: true,
  kind: true,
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
  project: { select: { name: true, import: { select: { provider: true } } } },
  assignee: { select: { ...agentRefSelect, currentConfigVersion: { select: { provider: true } } } },
} as const;
type BoardRow = Prisma.TaskGetPayload<{ select: typeof boardSelect }>;

type Db = PrismaClient | Prisma.TransactionClient;

/** Board extras (Phase 4): the latest pull request of coding tasks and the approval awaiting tasks wait for. */
async function boardExtras(db: Db, organizationId: string, rows: BoardRow[]) {
  const coding = rows.filter((r) => isCodingRole(r.assigneeRole)).map((r) => r.id);
  const awaiting = [...new Set(rows.filter((r) => r.status === 'awaiting_approval').map((r) => r.projectId))];
  const releaseTasks = rows.filter((r) => r.kind === 'release').map((r) => r.id);
  // Phase 7 (REQ-51, REQ-53): one window query, only when a task on the page is queued.
  const exhaustion = rows.some((r) => r.status === 'queued') ? await loadExhaustion(db) : null;
  const [pullRequests, approvalKinds, releases] = await readAll(db, [
    () => taskPullRequests(db, organizationId, coding),
    () => pendingApprovalKinds(db, organizationId, awaiting),
    () => latestTaskReleases(db, organizationId, releaseTasks, exhaustion),
  ] as const);
  return { pullRequests, approvalKinds, releases, exhaustion };
}

function toBoardTask(row: BoardRow, extras: Awaited<ReturnType<typeof boardExtras>>): BoardTask {
  const latest = extras.pullRequests.get(row.id)?.latest;
  const approvalKind: ApprovalKind | null = row.status === 'awaiting_approval' ? (extras.approvalKinds.get(row.id) ?? null) : null;
  const release = extras.releases.get(row.id);
  return {
    id: row.id,
    kind: row.kind,
    projectId: row.projectId,
    projectName: row.project.name,
    projectSource: row.project.import?.provider ?? null,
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
    latestPullRequest: latest ? { id: latest.id, number: latest.number, mergeState: latest.mergeState, baseBranch: latest.baseBranch } : null,
    approvalKind,
    release: release
      ? { releaseId: release.releaseId, version: release.version, candidate: release.candidate, status: release.status, phase: release.phase, waitingFor: release.waitingFor }
      : null,
    waitingFor: taskWaitingFor(row, row.assignee?.currentConfigVersion?.provider, extras.exhaustion),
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
  const extras = await boardExtras(prisma, ctx.organizationId, page.items);
  return { items: page.items.map((row) => toBoardTask(row, extras)), nextCursor: page.nextCursor, counts };
}

/** POST /tasks/:id/retry (REQ-14): the orchestration control re-queues the task; audited when it changed. */
export async function retry(
  prisma: PrismaClient,
  ctx: OrgContext,
  taskId: string,
  options: { ip: string | null },
): Promise<RetryTaskResponse> {
  return prisma.$transaction(async (tx) => {
    const result = await runControl(() =>
      retryTask(tx, { organizationId: ctx.organizationId, taskId }),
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
    return { ...toBoardTask(task, await boardExtras(tx, ctx.organizationId, [task])), reopenedTaskIds: result.reopenedTaskIds };
  });
}
