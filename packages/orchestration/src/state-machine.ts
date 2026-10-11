import type { TaskStatus } from '@aico/shared';

/** Task transitions the orchestrator may make in Phase 2A. Terminal states have no exits (cancel/resume are 2B). */
const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ['queued', 'blocked', 'cancelled'],
  queued: ['running', 'blocked', 'failed', 'cancelled'],
  // running → queued: a retryable failure, or a worker shutdown, puts the task back in line.
  running: ['succeeded', 'failed', 'blocked', 'queued', 'cancelled'],
  succeeded: [],
  failed: [],
  blocked: [],
  cancelled: [],
};

export function canTransitionTask(from: TaskStatus, to: TaskStatus): boolean {
  return TASK_TRANSITIONS[from].includes(to);
}

export class InvalidTransitionError extends Error {
  constructor(from: TaskStatus, to: TaskStatus) {
    super(`Invalid task transition ${from} → ${to}`);
    this.name = 'InvalidTransitionError';
  }
}

export function assertTaskTransition(from: TaskStatus, to: TaskStatus): void {
  if (!canTransitionTask(from, to)) throw new InvalidTransitionError(from, to);
}
