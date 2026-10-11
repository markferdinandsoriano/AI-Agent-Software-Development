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
 * reasons, `dependency_not_runnable_until_phase_5` and `plan_rejected` do not count against project completion.
 * `role_not_runnable_until_phase_3` and `_phase_4` are kept for rows written in Phases 2 and 3; new rows use
 * `_phase_5` (security, QA). `dependency_not_runnable_until_phase_5` (Phase 4, A-4): a task that depends on a task
 * which runs in a later phase.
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
  'dependency_not_runnable_until_phase_5',
] as const;
export type TaskBlockedReason = (typeof TASK_BLOCKED_REASONS)[number];

/** Reasons meaning "this role runs in a later phase": they count as complete for the project (REQ-12). */
export const LATER_PHASE_BLOCKED_REASONS: readonly TaskBlockedReason[] = [
  'role_not_runnable_until_phase_3',
  'role_not_runnable_until_phase_4',
  'role_not_runnable_until_phase_5',
  'dependency_not_runnable_until_phase_5',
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
  /** Phase 4 engineering runs (FRONTEND, BACKEND): the run's phases, ids and counts only. */
  'workspace.prepared',
  'diff.rejected',
  'commit.created',
  'check.finished',
  'pr.opened',
  'merge.finished',
  'merge.conflict',
] as const;
export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];

/** Why budget enforcement suspended an agent. */
export const AGENT_SUSPENDED_REASONS = ['daily_cost_limit', 'max_tokens_per_run'] as const;
export type AgentSuspendedReason = (typeof AGENT_SUSPENDED_REASONS)[number];

export const MODEL_TRANSPORTS = ['claude-cli', 'fake', 'anthropic-api'] as const;
export type ModelTransportName = (typeof MODEL_TRANSPORTS)[number];

export const COST_SOURCES = ['price_table', 'transport_reported'] as const;
export type CostSource = (typeof COST_SOURCES)[number];

/** `technical_plan` (Phase 4): the Engineering Lead's engineering tasks wait for it before running. */
export const APPROVAL_KINDS = ['project_plan', 'technical_plan'] as const;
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

/**
 * Roles the orchestrator can run (Phase 4). Delegations to any other role (SECURITY, QA) are stored as blocked.
 * UI_UX, FRONTEND and BACKEND tasks come only from the Engineering Lead's technical plan (the CEO may not delegate
 * them, a plan rule).
 */
export const RUNNABLE_AGENT_ROLES: readonly AgentRole[] = [
  'CEO',
  'BUSINESS_ANALYST',
  'PRODUCT_MANAGER',
  'ENGINEERING_LEAD',
  'UI_UX',
  'FRONTEND',
  'BACKEND',
];

/** Engineering roles that run in Phase 4: UI_UX writes a design spec; FRONTEND and BACKEND change code. */
export const ENGINEERING_RUNNABLE_ROLES = ['UI_UX', 'FRONTEND', 'BACKEND'] as const;
export type EngineeringRunnableRole = (typeof ENGINEERING_RUNNABLE_ROLES)[number];

/** Roles whose runs edit a repository workspace and deliver a pull request (Phase 4 coding runs). */
export const CODING_ROLES = ['FRONTEND', 'BACKEND'] as const;
export type CodingRole = (typeof CODING_ROLES)[number];

export function isCodingRole(role: AgentRole): role is CodingRole {
  return (CODING_ROLES as readonly AgentRole[]).includes(role);
}

export function isEngineeringRunnableRole(role: AgentRole): role is EngineeringRunnableRole {
  return (ENGINEERING_RUNNABLE_ROLES as readonly AgentRole[]).includes(role);
}

/** The planning chain, in the order the orchestrator enforces (precedence BA → PM → ENGINEERING_LEAD). */
export const PLANNING_ROLES = ['BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'ENGINEERING_LEAD'] as const;
export type PlanningRole = (typeof PLANNING_ROLES)[number];

export function isPlanningRole(role: AgentRole): role is PlanningRole {
  return (PLANNING_ROLES as readonly AgentRole[]).includes(role);
}

/**
 * Why a delegation to a role that cannot run yet is blocked (REQ-7, A-22): security and QA run in Phase 5. Null for
 * roles that run now (UI/UX, frontend and backend run from Phase 4).
 */
export function blockedReasonForRole(role: AgentRole): TaskBlockedReason | null {
  switch (role) {
    case 'SECURITY':
    case 'QA':
      return 'role_not_runnable_until_phase_5';
    default:
      return null;
  }
}

/**
 * What a task stores (ADR 0009): one immutable, versioned document per accepted output. The order is the precedence
 * in which input artifacts are given to a run (and capped). `design_spec` (UI/UX) and `code_change` (frontend and
 * backend: the agent's summary plus the orchestrator's diff stats; the code itself lives in Git) are Phase 4.
 */
export const ARTIFACT_KINDS = ['requirements', 'backlog', 'technical_plan', 'design_spec', 'code_change'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

export const ROLE_ARTIFACT_KINDS: Record<PlanningRole | EngineeringRunnableRole, ArtifactKind> = {
  BUSINESS_ANALYST: 'requirements',
  PRODUCT_MANAGER: 'backlog',
  ENGINEERING_LEAD: 'technical_plan',
  UI_UX: 'design_spec',
  FRONTEND: 'code_change',
  BACKEND: 'code_change',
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

/** Phase 4 repositories (ADR 0011): one per project, provisioned by the first coding run (A-8). */
export const REPOSITORY_PROVIDERS = ['local', 'github'] as const;
export type RepositoryProvider = (typeof REPOSITORY_PROVIDERS)[number];
export const REPOSITORY_STATUSES = ['provisioning', 'ready', 'failed'] as const;
export type RepositoryStatus = (typeof REPOSITORY_STATUSES)[number];

/** `open` → `merged | closed`. Only the orchestrator merges or closes. */
export const PULL_REQUEST_STATUSES = ['open', 'merged', 'closed'] as const;
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];
/**
 * Why a pull request was closed without merging: `conflict` (the rebase on main conflicted; the task reruns from fresh
 * main), `checks_failed` (checks still failed after the corrective call), `cancelled` (the project was cancelled),
 * `superseded` (a newer attempt of the task opened another pull request), `run_failed` (the run ended otherwise).
 */
export const PULL_REQUEST_CLOSED_REASONS = ['conflict', 'checks_failed', 'cancelled', 'superseded', 'run_failed'] as const;
export type PullRequestClosedReason = (typeof PULL_REQUEST_CLOSED_REASONS)[number];

/** Sandbox steps, in order (ADR 0010): install has registry network; build and test never do. */
export const CHECK_STEPS = ['install', 'build', 'test'] as const;
export type CheckStep = (typeof CHECK_STEPS)[number];
export const CHECK_RUN_STATUSES = ['passed', 'failed', 'timed_out', 'error'] as const;
export type CheckRunStatus = (typeof CHECK_RUN_STATUSES)[number];

/** A check log is stored capped at this many bytes (head and tail with a truncation marker in between). */
export const CHECK_LOG_MAX_BYTES = 256 * 1024;

/** Why a check run was recorded: the first commit, the commit after the corrective call, or the head rebased on main. */
export const CHECK_RUN_TRIGGERS = ['initial', 'corrected', 'rebased'] as const;
export type CheckRunTrigger = (typeof CHECK_RUN_TRIGGERS)[number];

/** Where an open pull request is in its run (written by the worker as it goes). */
export const PULL_REQUEST_PHASES = [
  'checks_running',
  'fixing',
  'waiting_for_dependencies',
  'waiting_for_merge',
  'rebasing',
  'rerunning_checks',
] as const;
export type PullRequestPhase = (typeof PULL_REQUEST_PHASES)[number];

/** One word per pull request (Phase 4 UX §1.6): the open phase, merged, or why it was closed. */
export const MERGE_STATES = [
  ...PULL_REQUEST_PHASES,
  'merged',
  'closed_conflict',
  'closed_cancelled',
  'closed_failed',
  'closed',
] as const;
export type MergeState = (typeof MERGE_STATES)[number];

export function mergeStateFor(pr: {
  status: PullRequestStatus;
  closedReason: PullRequestClosedReason | null;
  phase: PullRequestPhase | null;
}): MergeState {
  if (pr.status === 'merged') return 'merged';
  if (pr.status === 'closed') {
    switch (pr.closedReason) {
      case 'conflict':
        return 'closed_conflict';
      case 'cancelled':
        return 'closed_cancelled';
      case 'checks_failed':
      case 'run_failed':
        return 'closed_failed';
      default:
        return 'closed';
    }
  }
  return pr.phase ?? 'checks_running';
}

/**
 * Why an engineering run failed, more precisely than its category (Phase 4 UX §9). Null for every other run.
 * `provider_refused`, `provider_not_found`, `branch_protection_unavailable`, `repository_not_adopted` and
 * `provider_mismatch` are not retryable.
 */
export const RUN_FAILURE_DETAILS = [
  'guardrail_rejected',
  'checks_failed',
  'check_infrastructure',
  'merge_conflict',
  'provider_unavailable',
  'provider_refused',
  'provider_not_found',
  'branch_protection_unavailable',
  'sandbox_unavailable',
  /** A same-named repository exists that AI Company did not create (no template marker); it is never used. Not retryable. */
  'repository_not_adopted',
  /** The project's repository was created with another Git provider than the worker now uses. Not retryable. */
  'provider_mismatch',
] as const;
export type RunFailureDetail = (typeof RUN_FAILURE_DETAILS)[number];

/** Why a diff was rejected before commit (REQ-19). `tests_not_changed`: a `testsAdded` path is not in the diff. */
export const GUARDRAIL_REASON_CODES = [
  'protected_path',
  'symlink',
  'file_too_large',
  'too_many_files',
  'diff_too_large',
  'empty_diff',
  'invalid_path',
  'tests_not_changed',
] as const;
export type GuardrailReasonCode = (typeof GUARDRAIL_REASON_CODES)[number];
export interface GuardrailReason {
  code: GuardrailReasonCode;
  /** The repository-relative path (agent-chosen: render as text), when the reason concerns one file. */
  path?: string;
}

/**
 * Limits of one engineering task's change (diff guardrails, REQ-19): enforced by the orchestrator, shown in the UI.
 * `maxTotalBytes` is the sum of the new contents of all changed files.
 */
export const GUARDRAIL_LIMITS = {
  maxFiles: 60,
  maxFileBytes: 1024 * 1024,
  maxTotalBytes: 400 * 1024,
} as const;
