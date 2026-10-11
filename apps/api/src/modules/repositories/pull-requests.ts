import type { Prisma, PrismaClient } from '@aico/database';
import {
  type ApprovalKind,
  type CheckSummary,
  mergeStateFor,
  type PullRequestClosedReason,
  type PullRequestPhase,
  summarizeChecks,
  type TaskPullRequest,
  type TaskPullRequestRef,
} from '@aico/shared';

type Db = PrismaClient | Prisma.TransactionClient;

export const pullRequestSelect = {
  id: true,
  repositoryId: true,
  taskId: true,
  number: true,
  branch: true,
  status: true,
  closedReason: true,
  phase: true,
  headSha: true,
  externalUrl: true,
  mergedAt: true,
  createdAt: true,
} as const;
export type PullRequestRow = Prisma.PullRequestGetPayload<{ select: typeof pullRequestSelect }>;

export function mergeStateOf(row: { status: PullRequestRow['status']; closedReason: string | null; phase: string | null }) {
  return mergeStateFor({
    status: row.status,
    closedReason: row.closedReason as PullRequestClosedReason | null,
    phase: row.phase as PullRequestPhase | null,
  });
}

/** Check summaries of pull requests' current heads (one query for all of them). */
export async function checkSummaries(db: Db, organizationId: string, prs: readonly { id: string; headSha: string; status: PullRequestRow['status'] }[]): Promise<Map<string, CheckSummary>> {
  const result = new Map<string, CheckSummary>();
  if (prs.length === 0) return result;
  const runs = await db.checkRun.findMany({
    where: { organizationId, pullRequestId: { in: prs.map((pr) => pr.id) } },
    select: { id: true, pullRequestId: true, headSha: true, step: true, status: true, createdAt: true },
  });
  for (const pr of prs) result.set(pr.id, summarizeChecks(runs.filter((r) => r.pullRequestId === pr.id && r.headSha === pr.headSha), pr.status));
  return result;
}

/**
 * Per task: its latest pull request (merge state and check summary) and its earlier ones (A-9: derived from the
 * PullRequest rows, never stored on the task).
 */
export async function taskPullRequests(
  db: Db,
  organizationId: string,
  taskIds: readonly string[],
): Promise<Map<string, { latest: TaskPullRequest; earlier: TaskPullRequestRef[] }>> {
  const map = new Map<string, { latest: TaskPullRequest; earlier: TaskPullRequestRef[] }>();
  if (taskIds.length === 0) return map;
  const rows = await db.pullRequest.findMany({
    where: { organizationId, taskId: { in: [...taskIds] } },
    select: pullRequestSelect,
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
  });
  const latestRows = new Map<string, PullRequestRow>();
  for (const row of rows) if (!latestRows.has(row.taskId)) latestRows.set(row.taskId, row);
  const summaries = await checkSummaries(db, organizationId, [...latestRows.values()]);
  for (const [taskId, latest] of latestRows) {
    map.set(taskId, {
      latest: {
        id: latest.id,
        repositoryId: latest.repositoryId,
        number: latest.number,
        branch: latest.branch,
        status: latest.status,
        closedReason: latest.closedReason as PullRequestClosedReason | null,
        mergeState: mergeStateOf(latest),
        checkSummary: summaries.get(latest.id) ?? summarizeChecks([], latest.status),
        externalUrl: latest.externalUrl,
        mergedAt: latest.mergedAt?.toISOString() ?? null,
      },
      earlier: rows
        .filter((row) => row.taskId === taskId && row.id !== latest.id)
        .map((row) => ({ id: row.id, number: row.number, status: row.status, mergeState: mergeStateOf(row) })),
    });
  }
  return map;
}

/** Which pending approval each listed task waits for (from the approvals' payload task ids). */
export async function pendingApprovalKinds(db: Db, organizationId: string, projectIds: readonly string[]): Promise<Map<string, ApprovalKind>> {
  const map = new Map<string, ApprovalKind>();
  if (projectIds.length === 0) return map;
  const approvals = await db.approval.findMany({
    where: { organizationId, subjectType: 'project', subjectId: { in: [...projectIds] }, status: 'pending' },
    select: { kind: true, payload: true },
  });
  for (const approval of approvals) {
    const tasks = (approval.payload as { tasks?: { taskId?: unknown }[] } | null)?.tasks ?? [];
    for (const task of tasks) if (typeof task.taskId === 'string') map.set(task.taskId, approval.kind);
  }
  return map;
}
