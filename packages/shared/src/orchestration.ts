import type { AgentRole } from './agents.ts';

/** Phase 2 workflow vocabulary shared by the API, the worker and the web app. */

/**
 * `paused`: no new run starts (the in-flight run finishes). `cancelling`: cancel requested while a run is in
 * flight; becomes `cancelled` (terminal) once nothing runs.
 */
export const PROJECT_STATUSES = ['active', 'paused', 'cancelling', 'cancelled', 'completed', 'failed'] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

/**
 * Why a retry's agent cannot run: 409 AGENT_UNAVAILABLE `details.agentState`. `unassigned`: the task has no
 * agent, or the agent has no current configuration.
 */
export const UNAVAILABLE_AGENT_STATES = ['unassigned', 'archived', 'disabled', 'suspended'] as const;
export type UnavailableAgentState = (typeof UNAVAILABLE_AGENT_STATES)[number];

/** Why a project is paused: an owner/admin paused it, or the orchestrator did when the organization limit was reached. */
export const PROJECT_PAUSED_REASONS = ['owner', 'org_budget_exceeded'] as const;
export type ProjectPausedReason = (typeof PROJECT_PAUSED_REASONS)[number];

/** Statuses counted against MAX_ACTIVE_PROJECTS_PER_ORGANIZATION (A-13): pausing does not free a slot. */
export const OPEN_PROJECT_STATUSES: readonly ProjectStatus[] = ['active', 'paused', 'cancelling'];

/** `awaiting_approval`: a delegated task created while its plan waits for approval (Phase 2B). */
export const TASK_STATUSES = ['pending', 'awaiting_approval', 'queued', 'running', 'succeeded', 'failed', 'blocked', 'cancelled'] as const;
export type TaskStatus = (typeof TASK_STATUSES)[number];
export const TERMINAL_TASK_STATUSES: readonly TaskStatus[] = ['succeeded', 'failed', 'blocked', 'cancelled'];

export function isTerminalTaskStatus(status: TaskStatus): boolean {
  return TERMINAL_TASK_STATUSES.includes(status);
}

/**
 * Why a task cannot run (or, for `plan_rejected`, why it was cancelled). The `role_not_runnable_until_phase_*`
 * reasons and `plan_rejected` do not count against project completion. `role_not_runnable_until_phase_3` is kept
 * for rows written in Phase 2; new rows use `_phase_4` (UI/UX, frontend, backend) or `_phase_5` (security, QA).
 */
export const TASK_BLOCKED_REASONS = [
  'role_not_runnable_until_phase_3',
  'role_not_runnable_until_phase_4',
  'role_not_runnable_until_phase_5',
  'no_eligible_agent',
  'dependency_not_satisfiable',
  'agent_unavailable',
  'budget_exceeded',
  'org_budget_exceeded',
  'plan_rejected',
] as const;
export type TaskBlockedReason = (typeof TASK_BLOCKED_REASONS)[number];

/** Reasons meaning "this role runs in a later phase": they count as complete for the project (REQ-12). */
export const LATER_PHASE_BLOCKED_REASONS: readonly TaskBlockedReason[] = [
  'role_not_runnable_until_phase_3',
  'role_not_runnable_until_phase_4',
  'role_not_runnable_until_phase_5',
];

/** Blocked reasons an admin may retry (A-12); `failed` tasks are always retryable. */
export const RETRYABLE_BLOCKED_REASONS: readonly TaskBlockedReason[] = ['budget_exceeded', 'org_budget_exceeded', 'agent_unavailable'];

/** Whether POST /tasks/:id/retry accepts a task in this state (REQ-14). */
export function isRetryableTask(task: { status: TaskStatus; blockedReason: TaskBlockedReason | null }): boolean {
  if (task.status === 'failed') return true;
  return task.status === 'blocked' && task.blockedReason !== null && RETRYABLE_BLOCKED_REASONS.includes(task.blockedReason);
}

export const RUN_STATUSES = ['queued', 'running', 'succeeded', 'failed', 'timed_out', 'budget_exceeded', 'cancelled'] as const;
export type RunStatus = (typeof RUN_STATUSES)[number];

export const RUN_FAILURE_CATEGORIES = [
  'model_error',
  'tool_error',
  'validation_error',
  'policy_violation',
  'timeout',
  'cancelled_by_owner',
  /**
   * Phase 3: an input artifact failed its integrity check or could not be read (not retryable, no model call), or
   * the produced artifact could not be stored (retryable; the paid calls' cost is recorded).
   */
  'storage_error',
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
  /** Phase 3: an accepted planning output was stored as an artifact (`{ artifactId, kind, version, sizeBytes, sha256 }`). */
  'artifact.created',
] as const;
export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];

/** Why budget enforcement suspended an agent. */
export const AGENT_SUSPENDED_REASONS = ['daily_cost_limit', 'max_tokens_per_run'] as const;
export type AgentSuspendedReason = (typeof AGENT_SUSPENDED_REASONS)[number];

export const MODEL_TRANSPORTS = ['claude-cli', 'fake', 'anthropic-api'] as const;
export type ModelTransportName = (typeof MODEL_TRANSPORTS)[number];

export const COST_SOURCES = ['price_table', 'transport_reported'] as const;
export type CostSource = (typeof COST_SOURCES)[number];

export const APPROVAL_KINDS = ['project_plan'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
export const APPROVAL_SUBJECT_TYPES = ['project'] as const;
export type ApprovalSubjectType = (typeof APPROVAL_SUBJECT_TYPES)[number];
export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/** A run's transport cap for agents without a daily cost limit (A-6). Default of WORKER_DEFAULT_RUN_BUDGET_USD. */
export const DEFAULT_RUN_BUDGET_USD = '0.50';
/**
 * Daily limit for agents whose configuration sets none: the default of WORKER_DEFAULT_DAILY_LIMIT_USD, read by the
 * worker (enforcement) and the API (reporting the effective limit, A-7). Both must use the same value.
 */
export const DEFAULT_DAILY_LIMIT_USD = '5.00';
/** An agent or the organization is "near" its daily limit at this share of it (A-19). */
export const BUDGET_NEAR_RATIO = '0.8';

/** Roles the orchestrator can run (Phase 3). Delegations to any other role are stored as blocked. */
export const RUNNABLE_AGENT_ROLES: readonly AgentRole[] = ['CEO', 'BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'ENGINEERING_LEAD'];

/** The planning chain, in the order the orchestrator enforces (precedence BA → PM → ENGINEERING_LEAD). */
export const PLANNING_ROLES = ['BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'ENGINEERING_LEAD'] as const;
export type PlanningRole = (typeof PLANNING_ROLES)[number];

export function isPlanningRole(role: AgentRole): role is PlanningRole {
  return (PLANNING_ROLES as readonly AgentRole[]).includes(role);
}

/**
 * Why a delegation to a role that cannot run yet is blocked (REQ-7, A-22): UI/UX, frontend and backend run in
 * Phase 4; security and QA in Phase 5. Null for roles that run now.
 */
export function blockedReasonForRole(role: AgentRole): TaskBlockedReason | null {
  switch (role) {
    case 'UI_UX':
    case 'FRONTEND':
    case 'BACKEND':
      return 'role_not_runnable_until_phase_4';
    case 'SECURITY':
    case 'QA':
      return 'role_not_runnable_until_phase_5';
    default:
      return null;
  }
}

/** What a planning task stores (ADR 0009): one immutable, versioned document per accepted output. */
export const ARTIFACT_KINDS = ['requirements', 'backlog', 'technical_plan'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const ROLE_ARTIFACT_KINDS: Record<PlanningRole, ArtifactKind> = {
  BUSINESS_ANALYST: 'requirements',
  PRODUCT_MANAGER: 'backlog',
  ENGINEERING_LEAD: 'technical_plan',
};

/** Artifact content given to a downstream agent is capped per artifact and in total (REQ-9, A-13). */
export const ARTIFACT_INPUT_MAX_BYTES = 48 * 1024;
export const ARTIFACT_INPUTS_TOTAL_MAX_BYTES = 128 * 1024;

export const TASK_MAX_ATTEMPTS = 3;

/** Every attempt of a task shares this key (agent execution contract, invariant 4). */
export function taskIdempotencyKey(taskId: string): string {
  return `task:${taskId}`;
}

/** The job queue the API enqueues project work on and the worker polls. */
export const ORCHESTRATION_QUEUE = 'orchestration';

/** POST /projects (and reopening by retry) refuses while the organization has this many open projects (OPEN_PROJECT_STATUSES). */
export const MAX_ACTIVE_PROJECTS_PER_ORGANIZATION = 5;
