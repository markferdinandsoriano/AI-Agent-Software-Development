import { isTerminalTaskStatus, type ProjectStatus, type TaskBlockedReason, type TaskStatus } from '@aico/shared';

/**
 * Project status from its tasks (REQ-18, A-15): active until every task is terminal; then completed if every task
 * succeeded or awaits a later phase (`role_not_runnable_until_phase_3`), otherwise failed.
 */
export function deriveProjectStatus(tasks: readonly { status: TaskStatus; blockedReason: TaskBlockedReason | null }[]): ProjectStatus {
  if (tasks.some((task) => !isTerminalTaskStatus(task.status))) return 'active';
  const ok = tasks.every(
    (task) => task.status === 'succeeded' || (task.status === 'blocked' && task.blockedReason === 'role_not_runnable_until_phase_3'),
  );
  return ok ? 'completed' : 'failed';
}
