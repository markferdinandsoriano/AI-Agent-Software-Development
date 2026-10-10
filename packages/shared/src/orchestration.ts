import type { AgentRole } from './agents.ts';

/** Phase 2A workflow vocabulary shared by the API, the worker and the web app. */

export const PROJECT_STATUSES = ['active', 'completed', 'failed'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const TASK_STATUSES = ['pending', 'queued', 'running', 'succeeded', 'failed', 'blocked', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['succeeded', 'failed', 'blocked', 'cancelled'];

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}

/** Why a task cannot run. `role_not_runnable_until_phase_3` does not count against project completion. */
export const TASK_BLOCKED_REASONS = [
  'role_not_runnable_until_phase_3',
  'no_eligible_agent',
  'dependency_not_satisfiable',
  'agent_unavailable',
  'budget_exceeded',
] as const;
export type TaskBlockedReason = (typeof TASK_BLOCKED_REASONS)[number];

export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'timed_out', 'budget_exceeded', 'cancelled'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_FAILURE_CATEGORIES = [
  'model_error',
  'tool_error',
  'validation_error',
  'policy_violation',
  'timeout',
] as const;
export type RunFailureCategory = (typeof RUN_FAILURE_CATEGORIES)[number];

export const AGENT_EVENT_TYPES = [
  'run.started',
  'model.call',
  'model.result',
  'output.validated',
  'output.rejected',
  'budget.blocked',
  'run.finished',
] as const;
export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];

/** Why budget enforcement suspended an agent. */
export const AGENT_SUSPENDED_REASONS = ['daily_cost_limit', 'max_tokens_per_run'] as const;
export type AgentSuspendedReason = (typeof AGENT_SUSPENDED_REASONS)[number];

export const MODEL_TRANSPORTS = ['claude-cli', 'fake', 'anthropic-api'] as const;
export type ModelTransportName = (typeof MODEL_TRANSPORTS)[number];

export const COST_SOURCES = ['price_table', 'transport_reported'] as const;
export type CostSource = (typeof COST_SOURCES)[number];

/** Roles the orchestrator can run in Phase 2A. Delegations to any other role are stored as blocked. */
export const RUNNABLE_AGENT_ROLES: readonly AgentRole[] = ['CEO', 'BUSINESS_ANALYST'];

export const TASK_MAX_ATTEMPTS = 3;

/** Every attempt of a task shares this key (agent execution contract, invariant 4). */
export function taskIdempotencyKey(taskId: string): string {
  return `task:${taskId}`;
}

/** The job queue the API enqueues project work on and the worker polls. */
export const ORCHESTRATION_QUEUE = 'orchestration';

/** POST /projects refuses a new project while the organization has this many `active` ones (spend containment). */
export const MAX_ACTIVE_PROJECTS_PER_ORGANIZATION = 5;
