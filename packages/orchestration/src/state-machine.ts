import type { TaskStatus } from '@aico/shared';

/**
 * Task transitions the orchestrator (and its control functions) may make. `succeeded` and `cancelled` have no exits;
 * `failed` and `blocked` re-open only through an admin retry (Phase 2B).
 */
const TASK_TRANSITIONS: Record<TaskStatus, readonly TaskStatus[]> = {
  pending: ['queued', 'blocked', 'cancelled'],
  // A delegated task waiting for its plan's approval: approve → pending, reject or cancel → cancelled. Phase 5: a task
  // waiting for its quality-gate decision: accept → pending, reject → failed (REQ-47).
  awaiting_approval: ['pending', 'cancelled', 'failed'],
  queued: ['running', 'blocked', 'failed', 'cancelled'],
  // running → queued: a retryable failure, or a worker shutdown, puts the task back in line. running →
  // awaiting_approval: the quality gate stopped for an owner decision (Phase 5, A-3), or production waits for its
  // production_release approval (Phase 6). running → pending (Phase 6, REQ-4): a release run created fix tasks and waits
  // for them (release tasks only; the release pipeline is the only caller).
  running: ['succeeded', 'failed', 'blocked', 'queued', 'cancelled', 'awaiting_approval', 'pending'],
  succeeded: [],
  // Retry.
  failed: ['queued'],
  // Retry (eligible reasons), or pending again when a dependency is retried (dependency_not_satisfiable).
  blocked: ['queued', 'pending'],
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
