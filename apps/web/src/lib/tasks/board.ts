import type { TaskStatus, TaskStatusCounts } from '@aico/shared';

export type BoardColumnKey = 'pending' | 'queued' | 'running' | 'awaiting' | 'blocked' | 'done' | 'failed';
export interface BoardColumn {
  key: BoardColumnKey;
  label: string;
  statuses: readonly TaskStatus[];
}

/** REQ-32: seven columns in this fixed order; Failed/Cancelled holds two statuses. */
export const BOARD_COLUMNS: readonly BoardColumn[] = [
  { key: 'pending', label: 'Pending', statuses: ['pending'] },
  { key: 'queued', label: 'Queued', statuses: ['queued'] },
  { key: 'running', label: 'Running', statuses: ['running'] },
  { key: 'awaiting', label: 'Awaiting approval', statuses: ['awaiting_approval'] },
  { key: 'blocked', label: 'Blocked', statuses: ['blocked'] },
  { key: 'done', label: 'Done', statuses: ['succeeded'] },
  { key: 'failed', label: 'Failed/Cancelled', statuses: ['failed', 'cancelled'] },
];

/** At most this many newest cards per column (A-23). */
export const CARDS_PER_COLUMN = 50;

const byStatus = new Map(BOARD_COLUMNS.flatMap((column) => column.statuses.map((status) => [status as string, column] as const)));
const FALLBACK = BOARD_COLUMNS[0] as BoardColumn;

export function columnOf(status: string): BoardColumn {
  return byStatus.get(status) ?? FALLBACK;
}

export function columnCount(counts: TaskStatusCounts, column: BoardColumn): number {
  return column.statuses.reduce((sum, status) => sum + counts[status], 0);
}

export function parseColumn(value: string | undefined): BoardColumnKey | null {
  return BOARD_COLUMNS.find((column) => column.key === value)?.key ?? null;
}

/** U-4: the columns that need attention first; Pending when every column is empty. */
const PHONE_ORDER: readonly BoardColumnKey[] = ['running', 'awaiting', 'blocked', 'queued', 'pending', 'failed', 'done'];

export function initialPhoneColumn(counts: TaskStatusCounts): BoardColumnKey {
  for (const key of PHONE_ORDER) {
    const column = BOARD_COLUMNS.find((c) => c.key === key);
    if (column && columnCount(counts, column) > 0) return key;
  }
  return 'pending';
}

const BLOCKED_SHORT: Record<string, string> = {
  role_not_runnable_until_phase_3: 'Recorded before its role could run',
  // Legacy rows (A-3): written before UI/UX, frontend and backend agents ran.
  role_not_runnable_until_phase_4: 'Recorded before its role could run',
  // Phase 5 ux §10.2: security and QA run now, so these are rows recorded before they could.
  role_not_runnable_until_phase_5: 'Recorded before its role could run',
  dependency_not_runnable_until_phase_5: 'Waits on an earlier-recorded task',
  no_eligible_agent: 'No agent available',
  dependency_not_satisfiable: 'Waiting on a task that can’t finish',
  agent_unavailable: 'Agent unavailable',
  // Phase 7 ux §1.7: legacy and token-limit stops; the organization limit no longer exists.
  budget_exceeded: 'Run limit reached',
  org_budget_exceeded: 'Stopped by a removed limit',
};

export function blockedShortLabel(reason: string | null): string {
  return reason !== null && Object.hasOwn(BLOCKED_SHORT, reason) ? (BLOCKED_SHORT[reason] as string) : 'Can’t run';
}
