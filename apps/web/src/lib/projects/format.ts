import { LATER_PHASE_BLOCKED_REASONS, type ProjectStatus, type RunFailureCategory, type RunStatus, type TaskStatus } from '@aico/shared';

export type StatusVariant = 'neutral' | 'outline' | 'success' | 'warning' | 'destructive';
export interface StatusBadge {
  label: string;
  variant: StatusVariant;
}

const PROJECT_STATUS: Record<ProjectStatus, StatusBadge> = {
  active: { label: 'In progress', variant: 'outline' },
  paused: { label: 'Paused', variant: 'warning' },
  cancelling: { label: 'Cancelling', variant: 'warning' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
  completed: { label: 'Completed', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
};

const TASK_STATUS: Record<TaskStatus, StatusBadge> = {
  pending: { label: 'Waiting', variant: 'neutral' },
  awaiting_approval: { label: 'Awaiting approval', variant: 'warning' },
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
  cancelled_by_owner: 'The project was cancelled, so the run was stopped.',
  storage_error:
    'A stored document couldn’t be read or saved, so the run stopped and its output wasn’t used. Any model calls it made are included in the cost.',
};

/** `storage_error` told apart by the run's `storageFailure` (ux spec §2.3); never a key, path or hash. */
const STORAGE_FAILURE_TEXT: Record<string, string> = {
  input_integrity:
    'A document this task needed failed its integrity check or is missing, so the run stopped before any model call. No cost was recorded.',
  write_failed:
    'The agent’s document couldn’t be saved, so its output wasn’t used. The model calls it made are paid for and included in the cost. Retrying runs the task again.',
};

const STOPPED_BY_CANCEL = 'Why it stopped: the project was cancelled, so the run was stopped and its output wasn’t used.';
/** A call stopped mid-way by a cancel has no reported cost (A-3); never estimated. */
export const STOPPED_CALL_COST =
  'The cost shown covers completed model calls only. One call was stopped mid-way; its cost isn’t known and isn’t included.';

/** The explanation row under a failed, timed-out or budget-stopped run; null for other runs. */
export function failureExplanation(run: {
  status: string;
  failureCategory: string | null;
  failureMessage: string | null;
  costUnknown?: boolean;
  storageFailure?: string | null;
}): string | null {
  if (run.failureCategory === 'cancelled_by_owner') return run.costUnknown ? `${STOPPED_BY_CANCEL} ${STOPPED_CALL_COST}` : STOPPED_BY_CANCEL;
  if (run.status === 'budget_exceeded') return 'Stopped by a budget limit. The output was not used.';
  if (run.status !== 'failed' && run.status !== 'timed_out') return null;
  const category = run.failureCategory;
  const storage = category === 'storage_error' && run.storageFailure && Object.hasOwn(STORAGE_FAILURE_TEXT, run.storageFailure) ? STORAGE_FAILURE_TEXT[run.storageFailure] : undefined;
  const text =
    storage ?? (category !== null && Object.hasOwn(FAILURE_TEXT, category) ? FAILURE_TEXT[category as RunFailureCategory] : 'The run failed.');
  return `Why it failed: ${text}${run.failureMessage ? ` Details: ${run.failureMessage}` : ''}`;
}

const LATER_PHASE = new Set<string>(LATER_PHASE_BLOCKED_REASONS);
const LEGACY_PHASE_3 = 'role_not_runnable_until_phase_3';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface OutcomeNote {
  tone: 'info' | 'destructive';
  text: string;
  /** Show "View this project’s artifacts" (the project produced at least one document). */
  artifactsLink: boolean;
}

/** The static note shown once a project is completed or failed; null otherwise (the status banner covers the rest). */
export function outcomeNote(
  status: string,
  tasks: readonly { status: string; blockedReason: string | null; artifacts?: readonly unknown[] }[],
  manage: boolean,
): OutcomeNote | null {
  const artifactsLink = tasks.some((t) => (t.artifacts?.length ?? 0) > 0);
  if (status === 'completed') {
    const rejected = tasks.filter((t) => t.status === 'cancelled' && t.blockedReason === 'plan_rejected').length;
    if (rejected > 0) {
      return {
        tone: 'info',
        text: `Completed. The CEO’s plan was rejected, so its ${plural(rejected, 'delegated task', 'delegated tasks')} didn’t run.`,
        artifactsLink,
      };
    }
    const waiting = tasks.filter((t) => t.status === 'blocked' && t.blockedReason !== null && LATER_PHASE.has(t.blockedReason));
    if (waiting.length === 0) return { tone: 'info', text: 'Completed. Every task finished and its output was accepted.', artifactsLink };
    const n = waiting.length;
    const listed = n === 1 ? 'it’s' : 'they’re';
    if (waiting.every((t) => t.blockedReason === LEGACY_PHASE_3)) {
      return {
        tone: 'info',
        text: `Completed. ${plural(n, 'delegated task was', 'delegated tasks were')} recorded for roles that couldn’t run yet; ${listed} listed below as blocked.`,
        artifactsLink,
      };
    }
    const saved = artifactsLink ? 'The planning documents are saved, and ' : '';
    return {
      tone: 'info',
      text: `Completed. ${saved}${plural(n, 'task is', 'tasks are')} waiting for roles that run in Phase 4 or 5; ${listed} listed below as blocked.`,
      artifactsLink,
    };
  }
  if (status === 'failed') {
    const failed = tasks.filter((t) => t.status === 'failed').length;
    const blocked = tasks.filter((t) => t.status === 'blocked' && !(t.blockedReason !== null && LATER_PHASE.has(t.blockedReason))).length;
    const failedPart = `${plural(failed, 'task', 'tasks')} failed`;
    const summary =
      failed > 0 && blocked > 0
        ? `${failedPart} and ${blocked} ${blocked === 1 ? 'is' : 'are'} blocked`
        : failed > 0
          ? failedPart
          : blocked > 0
            ? `${blocked} ${blocked === 1 ? 'task is' : 'tasks are'} blocked`
            : 'The project stopped';
    const next = manage ? 'Retry a task to continue this project.' : 'An owner or admin can retry failed tasks.';
    return { tone: 'destructive', text: `Failed. ${summary}. ${next}`, artifactsLink };
  }
  return null;
}

/** Parses a non-negative decimal string ("10", "10.5", "0.000312") into integer micro-dollars, exactly. */
export function usdMicros(amount: string): bigint {
  const [whole = '0', fraction = ''] = amount.trim().split('.');
  return BigInt(whole || '0') * MICROS_PER_DOLLAR + BigInt(fraction.padEnd(6, '0').slice(0, 6) || '0');
}

/** -1, 0 or 1, comparing two decimal USD strings exactly. */
export function compareUsd(a: string, b: string): -1 | 0 | 1 {
  const x = usdMicros(a);
  const y = usdMicros(b);
  return x < y ? -1 : x > y ? 1 : 0;
}

/** Whole percent of `limit` that `spent` is, rounded down (exact, no floats). A zero limit is 100% once anything is spent. */
export function usdPercent(spent: string, limit: string): number {
  const s = usdMicros(spent);
  const l = usdMicros(limit);
  if (l === 0n) return s > 0n ? 100 : 0;
  return Number((s * 100n) / l);
}

/** The id of a task block on the project page (target of in-page task links). */
export const taskAnchorId = (taskId: string) => `task-${taskId}`;
