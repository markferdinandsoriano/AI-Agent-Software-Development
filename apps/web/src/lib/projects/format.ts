import type { ProjectStatus, RunFailureCategory, RunStatus, TaskStatus } from '@aico/shared';

export type StatusVariant = 'neutral' | 'outline' | 'success' | 'warning' | 'destructive';
export interface StatusBadge {
  label: string;
  variant: StatusVariant;
}

const PROJECT_STATUS: Record<ProjectStatus, StatusBadge> = {
  active: { label: 'In progress', variant: 'outline' },
  completed: { label: 'Completed', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
};

const TASK_STATUS: Record<TaskStatus, StatusBadge> = {
  pending: { label: 'Waiting', variant: 'neutral' },
  queued: { label: 'Queued', variant: 'neutral' },
  running: { label: 'Running', variant: 'outline' },
  succeeded: { label: 'Succeeded', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  blocked: { label: 'Blocked', variant: 'warning' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
};

const RUN_STATUS: Record<RunStatus, StatusBadge> = {
  queued: { label: 'Queued', variant: 'neutral' },
  running: { label: 'Running', variant: 'outline' },
  succeeded: { label: 'Succeeded', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  timed_out: { label: 'Timed out', variant: 'destructive' },
  budget_exceeded: { label: 'Budget limit reached', variant: 'warning' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
};

/** Unknown values (a newer API) render as a neutral badge with the raw value instead of crashing. */
function lookup<K extends string>(map: Record<K, StatusBadge>, value: string): StatusBadge {
  return Object.hasOwn(map, value) ? map[value as K] : { label: value, variant: 'neutral' };
}

export const projectStatusBadge = (status: string) => lookup(PROJECT_STATUS, status);
export const taskStatusBadge = (status: string) => lookup(TASK_STATUS, status);
export const runStatusBadge = (status: string) => lookup(RUN_STATUS, status);

/** Costs are the API's 6-decimal strings, shown verbatim (never parsed into a float). */
export function formatUsd(cost: string): string {
  return `$${cost}`;
}

const MICROS_PER_DOLLAR = 1_000_000n;

/** Exact sum of 6-decimal USD strings, computed in integer micro-dollars. */
export function sumUsd(costs: readonly string[]): string {
  let micros = 0n;
  for (const cost of costs) {
    const [whole = '0', fraction = ''] = cost.split('.');
    micros += BigInt(whole) * MICROS_PER_DOLLAR + BigInt(fraction.padEnd(6, '0').slice(0, 6));
  }
  return `${micros / MICROS_PER_DOLLAR}.${(micros % MICROS_PER_DOLLAR).toString().padStart(6, '0')}`;
}

const tokenFormat = new Intl.NumberFormat('en-US');
export function formatTokens(count: number): string {
  return tokenFormat.format(count);
}

/** "42 s" or "2 min 5 s"; "Running" while running; null when the timestamps were not recorded. */
export function formatDuration(run: { status: string; startedAt: string | null; finishedAt: string | null }): string | null {
  if (run.status === 'running') return 'Running';
  if (!run.startedAt || !run.finishedAt) return null;
  const seconds = Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const FAILURE_TEXT: Record<RunFailureCategory, string> = {
  model_error: 'The model call failed.',
  tool_error: 'The run failed.',
  timeout: 'The run took too long and was stopped.',
  validation_error: 'The agent’s answer didn’t match the required format, even after one correction request.',
  policy_violation: 'The run was refused: the assigned agent wasn’t allowed to run.',
};

/** The explanation row under a failed, timed-out or budget-stopped run; null for other runs. */
export function failureExplanation(run: { status: string; failureCategory: string | null; failureMessage: string | null }): string | null {
  if (run.status === 'budget_exceeded') return 'Stopped by a budget limit. The output was not used.';
  if (run.status !== 'failed' && run.status !== 'timed_out') return null;
  const category = run.failureCategory;
  const text = category !== null && Object.hasOwn(FAILURE_TEXT, category) ? FAILURE_TEXT[category as RunFailureCategory] : 'The run failed.';
  return `Why it failed: ${text}${run.failureMessage ? ` Details: ${run.failureMessage}` : ''}`;
}

const PHASE_3_BLOCK = 'role_not_runnable_until_phase_3';

/** The static note shown once a project is terminal; null while it is active. */
export function outcomeNote(
  status: string,
  tasks: readonly { status: string; blockedReason: string | null }[],
): { tone: 'info' | 'destructive'; text: string } | null {
  if (status === 'completed') {
    const waiting = tasks.filter((t) => t.status === 'blocked' && t.blockedReason === PHASE_3_BLOCK).length;
    if (waiting === 0) return { tone: 'info', text: 'Completed. Every task finished and its output was accepted.' };
    return {
      tone: 'info',
      text: `Completed. ${waiting} delegated ${waiting === 1 ? 'task is' : 'tasks are'} waiting for roles that run in Phase 3; they’re listed below as blocked.`,
    };
  }
  if (status === 'failed') {
    const failed = tasks.filter((t) => t.status === 'failed').length;
    const blocked = tasks.filter((t) => t.status === 'blocked' && t.blockedReason !== PHASE_3_BLOCK).length;
    const failedPart = `${failed} ${failed === 1 ? 'task' : 'tasks'} failed`;
    const summary =
      failed > 0 && blocked > 0
        ? `${failedPart} and ${blocked} ${blocked === 1 ? 'is' : 'are'} blocked`
        : failed > 0
          ? failedPart
          : blocked > 0
            ? `${blocked} ${blocked === 1 ? 'task is' : 'tasks are'} blocked`
            : 'The project stopped';
    return {
      tone: 'destructive',
      text: `Failed. ${summary}. Nothing else will run for this project in this version; retrying and resuming arrive in Phase 2B.`,
    };
  }
  return null;
}

/** The id of a task block on the project page (target of in-page task links). */
export const taskAnchorId = (taskId: string) => `task-${taskId}`;
