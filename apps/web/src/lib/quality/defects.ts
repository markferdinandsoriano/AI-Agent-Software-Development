import { DEFECT_SOURCES, DEFECT_STATUSES, SEVERITIES } from '@aico/shared';
import { defectStatusWord, sortDefects } from './format';

/**
 * Defect lists (Phase 5 ux §5, §6): ordering, the counts lines and the list filters. Counts are always the API's
 * facets, never summed from the rows on the page.
 */

type Row = { status: string; blocking: boolean; severity: string; createdAt: string };

/** Open blocking, open non-blocking, then the rest; within each, severity then newest (§5). */
export function orderPullRequestDefects<T extends Row>(rows: readonly T[]): T[] {
  const group = (row: Row) => (row.status === 'open' ? (row.blocking ? 0 : 1) : 2);
  const sorted = sortDefects(rows);
  return [...sorted].sort((a, b) => group(a) - group(b));
}

/** "{o} open ({b} blocking) · {f} fixed · …" with zero parts left out; null when every count is zero (§5). */
export function pullRequestCountsLine(byStatus: Record<string, number>, blockingOpen: number): string | null {
  const parts: string[] = [];
  for (const status of DEFECT_STATUSES) {
    const n = byStatus[status] ?? 0;
    if (n === 0) continue;
    parts.push(status === 'open' ? `${n} open${blockingOpen > 0 ? ` (${blockingOpen} blocking)` : ''}` : `${n} ${defectStatusWord(status)}`);
  }
  return parts.length > 0 ? parts.join(' · ') : null;
}

export const totalCount = (byStatus: Record<string, number>): number => DEFECT_STATUSES.reduce((sum, status) => sum + (byStatus[status] ?? 0), 0);

export interface DefectFilters {
  projectId?: string | undefined;
  status?: string | undefined;
  severity?: string | undefined;
  source?: string | undefined;
  pullRequestId?: string | undefined;
  taskId?: string | undefined;
  /** Phase 6: the defects of one release candidate (from the release page's "View all"). */
  releaseId?: string | undefined;
  cursor?: string | undefined;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const pick = (value: string | string[] | undefined) => (Array.isArray(value) ? value[0] : value);

/** Validates the list's URL parameters against the enums before calling the API; unknown values are dropped (U-9). */
export function parseDefectFilters(params: Record<string, string | string[] | undefined>): DefectFilters {
  const uuid = (key: string) => {
    const value = pick(params[key]);
    return value && UUID.test(value) ? value : undefined;
  };
  const oneOf = (key: string, allowed: readonly string[]) => {
    const value = pick(params[key]);
    return value && allowed.includes(value) ? value : undefined;
  };
  return {
    projectId: uuid('projectId'),
    pullRequestId: uuid('pullRequestId'),
    taskId: uuid('taskId'),
    releaseId: uuid('releaseId'),
    cursor: uuid('cursor'),
    status: oneOf('status', DEFECT_STATUSES),
    severity: oneOf('severity', SEVERITIES),
    source: oneOf('source', DEFECT_SOURCES),
  };
}

/** The list URL for a set of filters (pagination cursor last). */
export function defectsHref(filters: DefectFilters): string {
  const query = new URLSearchParams();
  for (const key of ['projectId', 'status', 'severity', 'source', 'pullRequestId', 'taskId', 'releaseId', 'cursor'] as const) {
    const value = filters[key];
    if (value) query.set(key, value);
  }
  const text = query.toString();
  return text ? `/defects?${text}` : '/defects';
}

/** "Back to defects" keeps the list's filters only when `from` is a `/defects` list path (U-10); never an open redirect. */
export function safeDefectsReturn(from: string | undefined): string {
  if (!from || !from.startsWith('/defects')) return '/defects';
  try {
    const url = new URL(from, 'http://local');
    if (url.origin !== 'http://local' || url.pathname !== '/defects') return '/defects';
    return defectsHref(parseDefectFilters(Object.fromEntries(url.searchParams)));
  } catch {
    return '/defects';
  }
}
