import 'server-only';
import { cache } from 'react';
import {
  approvalListResponseSchema,
  projectListResponseSchema,
  runListResponseSchema,
  type TaskListResponse,
  taskListResponseSchema,
  type UsageRange,
  usageResponseSchema,
  usageSubscriptionsResponseSchema,
} from '@aico/shared';
import { apiGet } from '../api/client';
import type { ApiResult } from '../api/request';
import { BOARD_COLUMNS, type BoardColumnKey, CARDS_PER_COLUMN } from '../tasks/board';

/** Pending approvals in the organization (nav badge); `null` when it can't be read, so no badge is shown. */
export const getPendingApprovalCount = cache(async (): Promise<number | null> => {
  const result = await apiGet('/api/v1/approvals?status=pending&limit=1', approvalListResponseSchema);
  return result.ok ? result.data.pendingCount : null;
});

export const getUsage = cache((range: UsageRange) => apiGet(`/api/v1/usage?range=${range}`, usageResponseSchema));

/** GET /usage/subscriptions (Owner and Admin only: a Viewer page never calls it, so it never sees a 403; ux §0.7). */
export const getUsageSubscriptions = cache(() => apiGet('/api/v1/usage/subscriptions', usageSubscriptionsResponseSchema));

/** Newest 100 projects for filter options (A-23: no paging UI for filters). */
export const getProjectOptions = cache(() => apiGet('/api/v1/projects?limit=100', projectListResponseSchema));

export interface BoardFilters {
  projectId?: string | undefined;
  agentId?: string | undefined;
  assigneeRole?: string | undefined;
}

export type BoardData = { columns: Record<BoardColumnKey, TaskListResponse['items']>; counts: TaskListResponse['counts'] };

/** One request per column (newest 50 each); every response carries the counts for the same project/agent/role filters. */
export async function loadBoard(filters: BoardFilters): Promise<ApiResult<BoardData>> {
  const results = await Promise.all(
    BOARD_COLUMNS.map((column) => {
      const query = new URLSearchParams({ limit: String(CARDS_PER_COLUMN) });
      if (filters.projectId) query.set('projectId', filters.projectId);
      if (filters.agentId) query.set('assigneeAgentId', filters.agentId);
      if (filters.assigneeRole) query.set('assigneeRole', filters.assigneeRole);
      for (const status of column.statuses) query.append('status', status);
      return apiGet(`/api/v1/tasks?${query.toString()}`, taskListResponseSchema);
    }),
  );
  const columns = {} as BoardData['columns'];
  let counts: TaskListResponse['counts'] | null = null;
  for (const [index, result] of results.entries()) {
    if (!result.ok) return result;
    const column = BOARD_COLUMNS[index];
    if (column) columns[column.key] = result.data.items;
    counts ??= result.data.counts;
  }
  if (!counts) throw new Error('The board has no columns');
  return { ok: true, data: { columns, counts }, sessionToken: null };
}

export const RECENT_RUNS_PAGE = 25;

export function loadRunningNow() {
  return apiGet('/api/v1/runs?status=running&limit=100', runListResponseSchema);
}

export function loadRecentRuns(filters: { agentId?: string | undefined; projectId?: string | undefined; status?: string | undefined; cursor?: string | undefined }) {
  const query = new URLSearchParams({ limit: String(RECENT_RUNS_PAGE) });
  if (filters.agentId) query.set('agentId', filters.agentId);
  if (filters.projectId) query.set('projectId', filters.projectId);
  if (filters.status) query.set('status', filters.status);
  if (filters.cursor) query.set('cursor', filters.cursor);
  return apiGet(`/api/v1/runs?${query.toString()}`, runListResponseSchema);
}

export const DECIDED_PAGE = 25;

/**
 * Pending approvals (oldest first) and one page of decided ones (newest first). The API lists pending ones first;
 * there are at most a handful (one per open project), so the first decided page asks for a few more and drops them.
 */
export async function loadApprovals(cursor: string | undefined) {
  const decidedQuery = new URLSearchParams({ limit: String(cursor ? DECIDED_PAGE : DECIDED_PAGE + 10) });
  if (cursor) decidedQuery.set('cursor', cursor);
  const [pending, page] = await Promise.all([
    apiGet('/api/v1/approvals?status=pending&limit=100', approvalListResponseSchema),
    apiGet(`/api/v1/approvals?${decidedQuery.toString()}`, approvalListResponseSchema),
  ]);
  if (!pending.ok) return pending;
  if (!page.ok) return page;
  const decided = page.data.items.filter((item) => item.status !== 'pending');
  const shown = decided.slice(0, DECIDED_PAGE);
  const more = decided.length > DECIDED_PAGE || page.data.nextCursor !== null;
  const last = shown.at(-1);
  return {
    ok: true as const,
    data: { pending: pending.data.items, pendingCount: pending.data.pendingCount, decided: shown, nextCursor: more && last ? last.id : null },
    sessionToken: null,
  };
}
