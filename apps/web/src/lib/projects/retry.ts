import { isRetryableTask, type ProjectTask } from '@aico/shared';

export type RetryView =
  | { kind: 'button' }
  | { kind: 'reenable'; agentId: string; agentName: string }
  | { kind: 'archived'; agentName: string }
  | { kind: 'viewer' }
  | { kind: 'none' };

/** What the task block offers after its status line (ux spec §2.6, U-11). The API stays the authority. */
export function retryView(task: Pick<ProjectTask, 'status' | 'blockedReason' | 'assignee'>, projectStatus: string, manage: boolean): RetryView {
  if (!isRetryableTask(task) || projectStatus === 'cancelling' || projectStatus === 'cancelled') return { kind: 'none' };
  if (!manage) return { kind: 'viewer' };
  const agent = task.assignee;
  if (agent?.archived) return { kind: 'archived', agentName: agent.name };
  if (agent && (!agent.enabled || agent.suspended)) return { kind: 'reenable', agentId: agent.id, agentName: agent.name };
  return { kind: 'button' };
}
