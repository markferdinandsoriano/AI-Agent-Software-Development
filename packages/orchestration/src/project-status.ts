import { isTerminalTaskStatus, LATER_PHASE_BLOCKED_REASONS, type ProjectStatus, type TaskBlockedReason, type TaskStatus } from '@aico/shared';

/**
 * Project status from its tasks (REQ-18, A-15): active until every task is terminal; then completed if every task
 * succeeded, awaits a later phase (`role_not_runnable_until_phase_3|4|5`, REQ-12) or was cancelled by a plan rejection
 * (`plan_rejected`, Phase 2B), otherwise failed. The caller decides whether the project may be finalized
 * (never over `cancelling` or `cancelled`).
 */
export function deriveProjectStatus(
  tasks: readonly { status: TaskStatus; blockedReason: TaskBlockedReason | null }[],
): Extract<ProjectStatus, 'active' | 'completed' | 'failed'> {
  if (tasks.some((task) => !isTerminalTaskStatus(task.status))) return 'active';
  const ok = tasks.every(
    (task) =>
      task.status === 'succeeded' ||
      (task.status === 'blocked' && task.blockedReason !== null && LATER_PHASE_BLOCKED_REASONS.includes(task.blockedReason)) ||
      (task.status === 'cancelled' && task.blockedReason === 'plan_rejected'),
  );
  return ok ? 'completed' : 'failed';
}
