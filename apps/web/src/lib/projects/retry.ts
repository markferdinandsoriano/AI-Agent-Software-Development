import { isRetryableTask, type ProjectTask, RETRY_EXTENSION_BLOCKED_REASONS } from '@aico/shared';

export type RetryView =
  | { kind: 'button' }
  | { kind: 'reenable'; agentId: string; agentName: string }
  | { kind: 'archived'; agentName: string }
  | { kind: 'viewer' }
  | { kind: 'none' };

type RetryTaskInput = Pick<ProjectTask, 'status' | 'blockedReason' | 'assignee'> & { parentRole?: ProjectTask['parentRole'] };

/**
 * What the task block offers after its status line (ux spec §2.6, U-11). Phase 5 (§10.1, A-10): the retry extension
 * reasons are offered only for children of an Engineering Team Lead task, and `dependency_not_runnable_until_phase_5`
 * only once every dependency succeeded (otherwise the API would answer 409). The API stays the authority.
 */
export function retryView(task: RetryTaskInput, projectStatus: string, manage: boolean, dependenciesSucceeded = true): RetryView {
  if (!isRetryableTask(task) || projectStatus === 'cancelling' || projectStatus === 'cancelled') return { kind: 'none' };
  if (task.status === 'blocked' && task.blockedReason !== null && RETRY_EXTENSION_BLOCKED_REASONS.includes(task.blockedReason)) {
    if (task.parentRole !== 'ENGINEERING_LEAD') return { kind: 'none' };
    if (task.blockedReason === 'dependency_not_runnable_until_phase_5' && !dependenciesSucceeded) return { kind: 'none' };
    // U-14: an unassigned task is offered Retry; the API assigns the oldest eligible agent or explains why it can't.
    if (!manage) return { kind: 'viewer' };
    return { kind: 'button' };
  }
  if (!manage) return { kind: 'viewer' };
  const agent = task.assignee;
  if (agent?.archived) return { kind: 'archived', agentName: agent.name };
  if (agent && (!agent.enabled || agent.suspended)) return { kind: 'reenable', agentId: agent.id, agentName: agent.name };
  return { kind: 'button' };
}
