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

/**
 * Why a project is paused: an owner/admin paused it. `org_budget_exceeded` is legacy (Phase 7 removed dollar limits,
 * ADR 0018): projects the old organization daily limit paused stay paused until resumed (Q4); nothing writes it now.
 */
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
  /**
   * ADR 0020 (C-20, A-4): the release task of a project whose repository is linked; releases need a template
   * repository. Counts as complete for the project.
   */
  'release_needs_template_repository',
] as const;
export type TaskBlockedReason = (typeof TASK_BLOCKED_REASONS)[number];

/** Reasons meaning "this role runs in a later phase": they count as complete for the project (REQ-12). */
export const LATER_PHASE_BLOCKED_REASONS: readonly TaskBlockedReason[] = [
  'role_not_runnable_until_phase_3',
  'role_not_runnable_until_phase_4',
  'role_not_runnable_until_phase_5',
  'dependency_not_runnable_until_phase_5',
  'release_needs_template_repository',
];

/**
 * Blocked reasons an admin may retry (A-12); `failed` tasks are always retryable. Phase 5 (REQ-17) adds the retry
 * extension: `no_eligible_agent`, `role_not_runnable_until_phase_5` and `dependency_not_runnable_until_phase_5`, accepted
 * only for children of an Engineering Lead task (409 TASK_NOT_RETRYABLE `not_engineering_task` otherwise), with an
 * eligible agent of the role (409 AGENT_UNAVAILABLE) and, for the dependency reason, every dependency succeeded (409
 * TASK_NOT_RETRYABLE `dependencies_not_done`).
 */
export const RETRYABLE_BLOCKED_REASONS: readonly TaskBlockedReason[] = [
  'budget_exceeded',
  'org_budget_exceeded',
  'agent_unavailable',
  'no_eligible_agent',
  'role_not_runnable_until_phase_5',
  'dependency_not_runnable_until_phase_5',
];

/** The retry-extension reasons (Phase 5, REQ-17): retried only under the extra rules above. */
export const RETRY_EXTENSION_BLOCKED_REASONS: readonly TaskBlockedReason[] = [
  'no_eligible_agent',
  'role_not_runnable_until_phase_5',
  'dependency_not_runnable_until_phase_5',
];

/** Stable `details.reason` values of a 409 TASK_NOT_RETRYABLE from POST /tasks/:id/retry. */
export const TASK_NOT_RETRYABLE_REASONS = ['status', 'blocked_reason', 'not_engineering_task', 'dependencies_not_done'] as const;
export type TaskNotRetryableReason = (typeof TASK_NOT_RETRYABLE_REASONS)[number];

/** Whether POST /tasks/:id/retry may accept a task in this state (REQ-14, REQ-17: the extension's rules still apply). */
export function isRetryableTask(task: { status: TaskStatus; blockedReason: TaskBlockedReason | null }): boolean {
  if (task.status === 'failed') return true;
  return task.status === 'blocked' && task.blockedReason !== null && RETRYABLE_BLOCKED_REASONS.includes(task.blockedReason);
}

/**
 * `needs_input` (Phase 5, ADR 0013): a coding run that ended waiting for an owner decision on its quality gate. It is
 * terminal for that run; after an approval a **new** run resumes the task (agent execution contract, S-7).
 */
export const RUN_STATUSES = [
  'queued',
  'running',
  'succeeded',
  'failed',
  'timed_out',
  /** A run limit stopped it: tokens per run (or, before Phase 7, a daily cost limit). */
  'budget_exceeded',
  'cancelled',
  'needs_input',
  /**
   * Phase 7 (ADR 0018, REQ-45): the provider reported its usage window exhausted during the run. Terminal for the run;
   * the task goes back to `queued`, its job waits for the reset, and neither the job's nor the task's attempt is spent.
   * `failureCategory` is `provider_rate_limited`; `deferral` says what it waits for.
   */
  'deferred',
] as const;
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
  /** Phase 7: the provider's usage window was exhausted (only on `deferred` runs; never a failure). */
  'provider_rate_limited',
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
  /** Phase 5 quality gate (ids, counts, codes and statuses only; never a secret value or finding text). */
  'secrets.scanned',
  'audit.finished',
  'review.started',
  'review.finished',
  'defects.recorded',
  'remediation.started',
  'gate.decided',
  /** Phase 6 release runs (ids, shas, statuses and counts only). */
  'release.cut',
  'release.checks_finished',
  'release.packaged',
  'deployment.started',
  'deployment.switched',
  'deployment.finished',
  'release.verified',
  'release.fix_round',
  'release.released',
  'release.skipped',
  /** Phase 7: the run stopped on an exhausted usage window (`{ provider, window, resetsAt, runAfter }`). */
  'run.deferred',
] as const;
export type AgentEventType = (typeof AGENT_EVENT_TYPES)[number];

/**
 * Why the orchestrator suspended an agent. Phase 7 removed `daily_cost_limit` (the migration lifted those suspensions);
 * audit entries written before still mention it in their metadata.
 */
export const AGENT_SUSPENDED_REASONS = ['max_tokens_per_run'] as const;
export type AgentSuspendedReason = (typeof AGENT_SUSPENDED_REASONS)[number];

/** `codex-cli` (Phase 7): the local `codex exec` login. The transport is chosen per call from the agent's provider. */
export const MODEL_TRANSPORTS = ['claude-cli', 'fake', 'anthropic-api', 'codex-cli'] as const;
export type ModelTransportName = (typeof MODEL_TRANSPORTS)[number];

export const COST_SOURCES = ['price_table', 'transport_reported'] as const;
export type CostSource = (typeof COST_SOURCES)[number];

/**
 * `technical_plan` (Phase 4): the Engineering Lead's engineering tasks wait for it before running. `quality_gate`
 * (Phase 5, ADR 0013): a pull request still blocked after its last remediation round waits for an Owner or Admin to
 * accept the remaining blocking defects (merge) or reject (the task fails); its subject is the task.
 */
export const APPROVAL_KINDS = ['project_plan', 'technical_plan', 'quality_gate', 'production_release'] as const;
export type ApprovalKind = (typeof APPROVAL_KINDS)[number];
/** `deployment` (Phase 6): a manual production deploy waiting for its `production_release` approval. */
export const APPROVAL_SUBJECT_TYPES = ['project', 'task', 'deployment'] as const;
export type ApprovalSubjectType = (typeof APPROVAL_SUBJECT_TYPES)[number];
export const APPROVAL_STATUSES = ['pending', 'approved', 'rejected', 'cancelled'] as const;
export type ApprovalStatus = (typeof APPROVAL_STATUSES)[number];

/**
 * Roles the orchestrator can run: every role from Phase 5. UI_UX, FRONTEND, BACKEND, SECURITY and QA tasks come only
 * from the Engineering Lead's technical plan (the CEO may not delegate them, a plan rule).
 */
export const RUNNABLE_AGENT_ROLES: readonly AgentRole[] = [
  'CEO',
  'BUSINESS_ANALYST',
  'PRODUCT_MANAGER',
  'ENGINEERING_LEAD',
  'UI_UX',
  'FRONTEND',
  'BACKEND',
  'SECURITY',
  'QA',
];

/**
 * Engineering roles: UI_UX writes a design spec; FRONTEND, BACKEND, SECURITY (hardening) and QA (tests only) change
 * code (Phase 5, ADR 0014); QA also writes the test plan.
 */
export const ENGINEERING_RUNNABLE_ROLES = ['UI_UX', 'FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const;
export type EngineeringRunnableRole = (typeof ENGINEERING_RUNNABLE_ROLES)[number];

/** Roles whose runs edit a repository workspace and deliver a pull request (coding runs, ADR 0014). */
export const CODING_ROLES = ['FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const;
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
 * Why a delegation to a role that cannot run yet is blocked. Every role runs from Phase 5, so this is null for every
 * role; the `role_not_runnable_until_phase_*` reasons stay readable on rows written earlier.
 */
export function blockedReasonForRole(_role: AgentRole): TaskBlockedReason | null {
  return null;
}

/**
 * What a task stores (ADR 0009): one immutable, versioned document per accepted output. The order is the precedence
 * in which input artifacts are given to a run (and capped). `design_spec` (UI/UX) and `code_change` (frontend and
 * backend: the agent's summary plus the orchestrator's diff stats; the code itself lives in Git) are Phase 4.
 */
export const ARTIFACT_KINDS = ['requirements', 'backlog', 'technical_plan', 'test_plan', 'design_spec', 'code_change'] as const;
export type ArtifactKind = (typeof ARTIFACT_KINDS)[number];

/** The artifact kind a role's coding or planning output is stored as (`test_plan` is the QA test plan's, by schema). */
export const ROLE_ARTIFACT_KINDS: Record<PlanningRole | EngineeringRunnableRole, ArtifactKind> = {
  BUSINESS_ANALYST: 'requirements',
  PRODUCT_MANAGER: 'backlog',
  ENGINEERING_LEAD: 'technical_plan',
  UI_UX: 'design_spec',
  FRONTEND: 'code_change',
  BACKEND: 'code_change',
  SECURITY: 'code_change',
  QA: 'code_change',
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
/** ADR 0020: `created` from the project template, or `linked` (an existing GitHub repository an Owner or Admin chose). */
export const REPOSITORY_ORIGINS = ['created', 'linked'] as const;
export type RepositoryOrigin = (typeof REPOSITORY_ORIGINS)[number];
/** ADR 0020 (C-6): why a linked repository failed its npm compatibility check (`failureDetail` link_incompatible). */
export const INCOMPATIBLE_REASONS = ['no_package_json', 'package_json_invalid', 'no_lockfile', 'not_npm', 'missing_script_build', 'missing_script_test'] as const;
export type IncompatibleReason = (typeof INCOMPATIBLE_REASONS)[number];
/**
 * ADR 0020 (A-2, REQ-24): why a target branch change failed; the repository stays `ready` on its previous target.
 * `target_branch_busy`: an agent pull request opened meanwhile; `target_branch_protected`: protected by rules the
 * platform did not set (C-23).
 */
export const RETARGET_FAILURE_DETAILS = [
  'provider_unavailable',
  'provider_refused',
  'provider_not_found',
  'branch_protection_unavailable',
  'github_not_connected',
  'github_connection_invalid',
  'github_permission_missing',
  'target_branch_missing',
  'target_branch_busy',
  'target_branch_protected',
] as const;
export type RetargetFailureDetail = (typeof RETARGET_FAILURE_DETAILS)[number];
/** The token permissions the platform needs beyond Metadata (read), named in `permission_missing` details. */
export const GITHUB_PERMISSIONS = ['administration', 'contents', 'pull_requests', 'statuses'] as const;
export type GitHubPermission = (typeof GITHUB_PERMISSIONS)[number];
/** ADR 0020 (C-18): a finer reason under a run's `failureDetail` (`branch_exists` under provider_refused). */
export const RUN_FAILURE_REASONS = ['branch_exists'] as const;
export type RunFailureReason = (typeof RUN_FAILURE_REASONS)[number];

/** `open` → `merged | closed`. Only the orchestrator merges or closes. */
export const PULL_REQUEST_STATUSES = ['open', 'merged', 'closed'] as const;
export type PullRequestStatus = (typeof PULL_REQUEST_STATUSES)[number];
/**
 * Why a pull request was closed without merging: `conflict` (the rebase on main conflicted; the task reruns from fresh
 * main), `checks_failed` (checks still failed after the corrective call), `cancelled` (the project was cancelled),
 * `superseded` (a newer attempt of the task opened another pull request), `run_failed` (the run ended otherwise),
 * `gate_rejected` (Phase 5: an Owner or Admin rejected its quality gate; closed in the database only, A-32).
 */
export const PULL_REQUEST_CLOSED_REASONS = ['conflict', 'checks_failed', 'cancelled', 'superseded', 'run_failed', 'gate_rejected'] as const;
export type PullRequestClosedReason = (typeof PULL_REQUEST_CLOSED_REASONS)[number];

/**
 * Every check step, in gate order: the sandbox steps (install has registry network; build, lint and test never do), the
 * dependency audit and the secret scan (orchestrator-run, Phase 5, ADR 0012), and from Phase 6 the release image
 * (`package`) and the staging smoke tests (`smoke`), which only release check runs have.
 */
export const CHECK_STEPS = ['install', 'build', 'lint', 'test', 'audit', 'secrets', 'package', 'smoke'] as const;
export type CheckStep = (typeof CHECK_STEPS)[number];
/** The steps of a pull request's quality gate (Phase 5): a pull request never has `package` or `smoke` runs. */
export const PULL_REQUEST_CHECK_STEPS = ['install', 'build', 'lint', 'test', 'audit', 'secrets'] as const satisfies readonly CheckStep[];
/** The steps of a release's checks (Phase 6, REQ-29–REQ-31, REQ-50), in order. */
export const RELEASE_CHECK_STEPS = ['install', 'build', 'lint', 'test', 'audit', 'package', 'smoke'] as const satisfies readonly CheckStep[];
/** The steps that run in the sandbox on the workspace, in order (runChecks iterates these, A-2). */
export const SANDBOX_STEPS = ['install', 'build', 'lint', 'test'] as const;
export type SandboxCheckStep = (typeof SANDBOX_STEPS)[number];
/** The steps a pre-Phase-5 pull request was checked with (its check summary uses only these). */
export const PHASE4_CHECK_STEPS = ['install', 'build', 'test'] as const;
/** `skipped` (Phase 5): lint on a template v1 repository or off by policy, audit off by policy; no container ran. */
export const CHECK_RUN_STATUSES = ['passed', 'failed', 'timed_out', 'error', 'skipped'] as const;
export type CheckRunStatus = (typeof CHECK_RUN_STATUSES)[number];

/** A check log is stored capped at this many bytes (head and tail with a truncation marker in between). */
export const CHECK_LOG_MAX_BYTES = 256 * 1024;

/**
 * Why a check run was recorded: the first commit, the commit after the corrective call, the head rebased on main,
 * a remediation round's commit (Phase 5), or the head rebased by the run that resumes after an accepted quality gate.
 */
export const CHECK_RUN_TRIGGERS = ['initial', 'corrected', 'rebased', 'remediation', 'resumed', 'release'] as const;
export type CheckRunTrigger = (typeof CHECK_RUN_TRIGGERS)[number];

/** Where an open pull request is in its run (written by the worker as it goes). */
export const PULL_REQUEST_PHASES = [
  'checks_running',
  'fixing',
  'waiting_for_dependencies',
  'waiting_for_merge',
  'rebasing',
  'rerunning_checks',
  /** Phase 5: the audit and the secrets record run. */
  'scanning',
  /** Phase 5: the security and QA reviews run. */
  'reviewing',
  /** Phase 5: the coding agent fixes the open blocking defects (a remediation round). */
  'remediating',
  /** Phase 5: blocked after the last round; waits for an Owner or Admin decision (`quality_gate` approval). */
  'awaiting_decision',
] as const;
export type PullRequestPhase = (typeof PULL_REQUEST_PHASES)[number];

/** One word per pull request (Phase 4 UX §1.6): the open phase, merged, or why it was closed. */
export const MERGE_STATES = [
  ...PULL_REQUEST_PHASES,
  'merged',
  'closed_conflict',
  'closed_cancelled',
  'closed_failed',
  'closed_gate_rejected',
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
      case 'gate_rejected':
        return 'closed_gate_rejected';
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
  /**
   * Phase 5: a required reviewer (SECURITY or QA agent) was missing, unavailable or over its budget, or a review call
   * failed (model, transport or timeout). Retryable once the reviewer is usable.
   */
  'review_unavailable',
  /** Phase 5: a review output was still invalid after its corrective call. Not retried automatically (A-7). */
  'review_invalid',
  /** Phase 5: an Owner or Admin rejected the pull request's quality gate. */
  'gate_rejected',
  /** Phase 6: a release check or the package step failed because of the code on main. Retryable by an admin only. */
  'release_build_failed',
  /** Phase 6: the staging smoke tests failed with no fix round left. Retryable by an admin. */
  'verification_failed',
  /** Phase 6: the production release was rejected. Retryable by an admin. */
  'release_rejected',
  /** Phase 6: the production deploy failed and the previous release kept (or got back) production. Retryable. */
  'production_deploy_failed',
  /** Phase 6: Podman, the image store, a port or the network failed (not the code). Retryable. */
  'deploy_infrastructure',
  /** Phase 6: the release image is no longer in the image store. Not retryable. */
  'release_image_missing',
  /**
   * ADR 0020: the repository is on GitHub and no connection (nor the deprecated env configuration) covers its owner.
   * Not retried automatically (C-21); an admin retries after connecting.
   */
  'github_not_connected',
  /** ADR 0020: the organization's GitHub connection is invalid (token rejected, owner gone, key unavailable). Not retried automatically. */
  'github_connection_invalid',
  /** ADR 0020: GitHub refused for a missing token permission (the run's `failurePermission`). Not retried automatically. */
  'github_permission_missing',
  /** ADR 0020: the repository's target branch no longer exists on the remote. Not retried automatically. */
  'target_branch_missing',
  /** ADR 0020: the linked repository failed its compatibility check (`incompatibleReason`). Not retried automatically. */
  'link_incompatible',
  /**
   * Phase 7 (ADR 0018 amendment, A-1): the agent's provider cannot run this purpose (Codex reviews or coding: its
   * sandbox is not confined to the workspace). Category `policy_violation`, not retryable, no model call.
   */
  'provider_unsupported_for_purpose',
] as const;
export type RunFailureDetail = (typeof RUN_FAILURE_DETAILS)[number];

/**
 * Why a diff was rejected before commit (REQ-19). `tests_not_changed`: a `testsAdded` path is not in the diff.
 * `secret_detected` (Phase 5): a blocking secret in an added line or in the agent's text (path, line and rule id only,
 * never the value; agent text fields use the path `agent:<field>`; a secret in a changed file name has no `line` and a
 * masked `path`). `outside_role_scope` (Phase 5): a QA change touched a file that is not a test or documentation.
 * `binary_file` (Phase 5 fix S5-2): the change adds or modifies a binary file (git: NUL bytes) that is not a png, jpg,
 * jpeg, gif, webp or ico image.
 */
export const GUARDRAIL_REASON_CODES = [
  'protected_path',
  'symlink',
  'file_too_large',
  'too_many_files',
  'diff_too_large',
  'empty_diff',
  'invalid_path',
  'tests_not_changed',
  'secret_detected',
  'outside_role_scope',
  'binary_file',
] as const;
export type GuardrailReasonCode = (typeof GUARDRAIL_REASON_CODES)[number];
export interface GuardrailReason {
  code: GuardrailReasonCode;
  /** The repository-relative path (agent-chosen: render as text), when the reason concerns one file. */
  path?: string;
  /** `secret_detected`: the 1-based line of the hit. */
  line?: number;
  /** `secret_detected`: the scanner rule that matched (SECRET_RULE_IDS). Never the value. */
  ruleId?: string;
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

// ---------------------------------------------------------------------------------------------------------------------
// Phase 5: security and quality (ADRs 0012–0014).

/**
 * The gates of a pull request, in the fixed order the UI shows them (REQ-28): the check steps, then the two agent
 * reviews.
 */
export const QUALITY_GATES = ['install', 'build', 'lint', 'test', 'audit', 'secrets', 'security_review', 'qa_review'] as const;
export type QualityGate = (typeof QUALITY_GATES)[number];

/**
 * A gate's status: `pending` (no result yet), the check run's status (`passed`, `failed`, `timed_out`, `error`,
 * `skipped`), or for reviews `passed`, `changes_requested` (blocking findings), `error` (invalid output) or `skipped`.
 */
export const GATE_STATUSES = ['pending', 'passed', 'failed', 'timed_out', 'error', 'skipped', 'changes_requested'] as const;
export type GateStatus = (typeof GATE_STATUSES)[number];

/**
 * Why a gate did not run: `policy_off` (the organization's quality policy turned it off), `template_v1` (lint on a
 * repository created before template v2), `docs_only` (reviews of a documentation-only change), `no_change` (a SECURITY
 * or QA result with no change), `script_missing` (ADR 0020: lint on a linked repository whose package.json has no
 * `lint` script).
 */
export const GATE_SKIP_REASONS = ['policy_off', 'template_v1', 'docs_only', 'no_change', 'script_missing'] as const;
export type GateSkipReason = (typeof GATE_SKIP_REASONS)[number];

/** Finding and defect severities, most severe first. */
export const SEVERITIES = ['critical', 'high', 'medium', 'low'] as const;
export type Severity = (typeof SEVERITIES)[number];

/** True when `severity` is at least as severe as `threshold` (critical > high > medium > low). */
export function severityAtLeast(severity: Severity, threshold: Severity): boolean {
  return SEVERITIES.indexOf(severity) <= SEVERITIES.indexOf(threshold);
}

/** Organization quality policy (REQ-8): owner-editable, snapshotted per pull request at its run's start (REQ-9). */
export interface QualityPolicy {
  v: 1;
  lint: boolean;
  audit: boolean;
  securityReview: boolean;
  qaReview: boolean;
  /** Findings at or above this severity block the merge (and become blocking defects). */
  blockSeverity: Severity;
  /** Remediation rounds per attempt before the owner decides (0–3). */
  maxRemediationRounds: number;
}

export const DEFAULT_QUALITY_POLICY: QualityPolicy = {
  v: 1,
  lint: true,
  audit: true,
  securityReview: true,
  qaReview: true,
  blockSeverity: 'high',
  maxRemediationRounds: 2,
};
export const MAX_REMEDIATION_ROUNDS = 3;

/** A nested review run's purpose (ADR 0013); `task` is a top-level run. */
export const RUN_PURPOSES = ['task', 'security_review', 'qa_review', 'release_security_review', 'release_qa_verification'] as const;
export type RunPurpose = (typeof RUN_PURPOSES)[number];

export const REVIEW_KINDS = ['security', 'qa'] as const;
export type ReviewKind = (typeof REVIEW_KINDS)[number];
/** The verdict is the orchestrator's (REQ-40), never the model's. */
export const REVIEW_VERDICTS = ['passed', 'changes_requested', 'skipped', 'error'] as const;
export type ReviewVerdict = (typeof REVIEW_VERDICTS)[number];
export const REVIEW_SKIP_REASONS = ['docs_only', 'policy_off'] as const;
export type ReviewSkipReason = (typeof REVIEW_SKIP_REASONS)[number];

export const DEFECT_SOURCES = ['security_review', 'qa_review', 'secrets', 'audit', 'release_security_review', 'release_qa_verification', 'smoke'] as const;
export type DefectSource = (typeof DEFECT_SOURCES)[number];
/** `open → fixed | accepted | wont_fix | obsolete`, all terminal (REQ-43). */
export const DEFECT_STATUSES = ['open', 'fixed', 'accepted', 'wont_fix', 'obsolete'] as const;
export type DefectStatus = (typeof DEFECT_STATUSES)[number];
/** What an Admin may set on an open non-blocking defect (POST /defects/:id/resolution). */
export const DEFECT_RESOLUTION_STATUSES = ['accepted', 'wont_fix'] as const;
export type DefectResolutionStatus = (typeof DEFECT_RESOLUTION_STATUSES)[number];

/** Why a pull request waits for an owner decision (the `quality_gate` approval payload, REQ-7). */
/**
 * `time_exhausted` (P-1): too little of the run's deadline was left for another review or remediation round (twice the
 * review call timeout plus a merge reserve), so the run stopped for the owner instead of timing out. `agent_budget` and
 * `org_budget` are legacy (Phase 7 removed dollar limits): approvals written before still carry them; nothing new does.
 */
export const QUALITY_GATE_STOP_REASONS = ['rounds_exhausted', 'not_remediable', 'agent_budget', 'org_budget', 'time_exhausted'] as const;
export type QualityGateStopReason = (typeof QUALITY_GATE_STOP_REASONS)[number];

/** Pre-Phase-5 coding tasks and others report `not_applicable` (REQ-61). */
export const TASK_GATE_STATES = ['pending', 'passed', 'failed', 'awaiting_decision', 'not_applicable'] as const;
export type TaskGateState = (typeof TASK_GATE_STATES)[number];

/** Secret scanner rules (ADR 0012, REQ-18). Known formats are critical; the rest high (assignment: low in test files). */
export const SECRET_RULE_IDS = [
  'aws_access_key_id',
  'github_token',
  'github_fine_grained_token',
  'anthropic_api_key',
  'openai_api_key',
  'slack_token',
  'stripe_live_key',
  'google_api_key',
  'npm_token',
  'private_key',
  'jwt',
  'url_credentials',
  'credential_assignment',
] as const;
export type SecretRuleId = (typeof SECRET_RULE_IDS)[number];

/** The key every coding task of a Phase 5 technical plan depends on (REQ-10); `-2`, `-3` on a key collision. */
export const TEST_PLAN_TASK_KEY = 'qa-test-plan';

/**
 * A test file for the QA role scope and the secret scanner's test downgrade (REQ-14): `*.test.*` or `*.spec.*`, or any
 * file under a `__tests__/`, `__fixtures__/`, `__mocks__/` or `test-utils/` directory. Case-insensitive.
 */
export function isTestPath(path: string): boolean {
  const parts = path.toLowerCase().split('/');
  const base = parts.at(-1) ?? '';
  if (/\.(test|spec)\.[^/]+$/.test(base)) return true;
  return parts.slice(0, -1).some((part) => part === '__tests__' || part === '__fixtures__' || part === '__mocks__' || part === 'test-utils');
}

// ---------------------------------------------------------------------------------------------------------------------
// Phase 6: autonomous delivery (ADRs 0015–0017).

/** `release` (Phase 6, ADR 0016): the one task per project whose run is the release pipeline (no model call of its own). */
export const TASK_KINDS = ['work', 'release'] as const;
export type TaskKind = (typeof TASK_KINDS)[number];
/** The release task's delegation key (`release-2`, … when the plan already uses it). */
export const RELEASE_TASK_KEY = 'release';
/** Fix tasks of a release are keyed `release-fix-<round>-<role lowercase>[-n]`. */
export const RELEASE_FIX_TASK_PREFIX = 'release-fix-';

/**
 * A release candidate's status (spec "Data model", A-4): `abandoned` (an interrupted attempt the next cut replaced),
 * `cancelled` (its project was cancelled). Every status but `building`, `verifying` and `verified` is terminal.
 */
export const RELEASE_STATUSES = ['building', 'build_failed', 'verifying', 'verification_failed', 'verified', 'released', 'rejected', 'superseded', 'cancelled', 'abandoned'] as const;
export type ReleaseStatus = (typeof RELEASE_STATUSES)[number];
export const TERMINAL_RELEASE_STATUSES: readonly ReleaseStatus[] = ['build_failed', 'verification_failed', 'released', 'rejected', 'superseded', 'cancelled', 'abandoned'];
export function isTerminalReleaseStatus(status: ReleaseStatus): boolean {
  return TERMINAL_RELEASE_STATUSES.includes(status);
}
/** Where a non-terminal release is in its pipeline (`finalizing`: tags and the GitHub release, A-25). */
export const RELEASE_PHASES = [
  'checks',
  'packaging',
  'deploying_staging',
  'smoke',
  'reviewing',
  'fixing',
  'awaiting_approval',
  'waiting_for_window',
  'waiting_for_capacity',
  /** Phase 7 (REQ-47): a release reviewer's provider is exhausted; the reviews continue after the reset (`waitingFor`). */
  'waiting_for_usage_window',
  'deploying_production',
  'finalizing',
] as const;
export type ReleasePhase = (typeof RELEASE_PHASES)[number];
/** The orchestrator's verdict on a verified (or failed) candidate; never the model's. */
export const RELEASE_VERDICTS = ['passed', 'failed', 'risk'] as const;
export type ReleaseVerdict = (typeof RELEASE_VERDICTS)[number];

export const ENVIRONMENT_NAMES = ['staging', 'production'] as const;
export type EnvironmentName = (typeof ENVIRONMENT_NAMES)[number];
export const ENVIRONMENT_STATUSES = ['empty', 'deploying', 'running', 'stopped', 'failed'] as const;
export type EnvironmentStatus = (typeof ENVIRONMENT_STATUSES)[number];
export const ENVIRONMENT_HEALTH = ['unknown', 'healthy', 'unhealthy'] as const;
export type EnvironmentHealth = (typeof ENVIRONMENT_HEALTH)[number];
/** What the environment should be doing; `running` ones count toward WORKER_MAX_RUNNING_ENVIRONMENTS (host-wide). */
export const ENVIRONMENT_DESIRED_STATES = ['running', 'stopped'] as const;
export type EnvironmentDesiredState = (typeof ENVIRONMENT_DESIRED_STATES)[number];
/**
 * S6-3: WORKER_MAX_ENVIRONMENTS_PER_ORG's default, environments one organization may have desired running (never more
 * than WORKER_MAX_RUNNING_ENVIRONMENTS, the host's limit, which caps it when lower). The API and the worker must match.
 */
export const DEFAULT_MAX_ENVIRONMENTS_PER_ORGANIZATION = 3;

/** WORKER_MAX_ENVIRONMENTS_PER_ORG when unset: the default, or the host's limit when that is lower. */
export function defaultEnvironmentsPerOrganization(maxRunningEnvironments: number): number {
  return Math.min(DEFAULT_MAX_ENVIRONMENTS_PER_ORGANIZATION, maxRunningEnvironments);
}

export const DEPLOYMENT_ACTIONS = ['deploy', 'rollback', 'stop', 'start'] as const;
export type DeploymentAction = (typeof DEPLOYMENT_ACTIONS)[number];
/** `reconcile`: started by the worker at startup to bring an environment back to its desired state (system actor). */
export const DEPLOYMENT_TRIGGERS = ['release_pipeline', 'manual', 'reconcile'] as const;
export type DeploymentTrigger = (typeof DEPLOYMENT_TRIGGERS)[number];
export const DEPLOYMENT_STATUSES = ['awaiting_approval', 'waiting', 'queued', 'running', 'succeeded', 'failed', 'rolled_back', 'cancelled', 'rejected'] as const;
export type DeploymentStatus = (typeof DEPLOYMENT_STATUSES)[number];
export const TERMINAL_DEPLOYMENT_STATUSES: readonly DeploymentStatus[] = ['succeeded', 'failed', 'rolled_back', 'cancelled', 'rejected'];
/** Requests that wait before the lane takes them (A-10): at most one pending `deploy` per environment. */
export const PENDING_DEPLOYMENT_STATUSES: readonly DeploymentStatus[] = ['awaiting_approval', 'waiting'];
export const DEPLOYMENT_PHASES = ['starting', 'health', 'probes', 'smoke', 'switching', 'draining'] as const;
export type DeploymentPhase = (typeof DEPLOYMENT_PHASES)[number];
/**
 * Why a deployment failed: `interrupted` (its worker stopped; recovered by the next lease holder or reconcile),
 * `health_failed`, `probes_failed`, `smoke_failed` (the new pod was removed, the environment unchanged),
 * `post_switch_failed` (production switched back, status `rolled_back`), `release_image_missing`,
 * `deploy_infrastructure` (podman, network or edge), `ports_exhausted`, `capacity` (WORKER_MAX_RUNNING_ENVIRONMENTS).
 */
export const DEPLOYMENT_FAILURE_DETAILS = [
  'interrupted',
  'health_failed',
  'probes_failed',
  'smoke_failed',
  'post_switch_failed',
  'release_image_missing',
  'deploy_infrastructure',
  'ports_exhausted',
  'capacity',
] as const;
export type DeploymentFailureDetail = (typeof DEPLOYMENT_FAILURE_DETAILS)[number];

export const RELEASE_REVIEW_KINDS = ['security_readiness', 'qa_verification'] as const;
export type ReleaseReviewKind = (typeof RELEASE_REVIEW_KINDS)[number];
/** Same vocabulary as pull request reviews: the verdict is the orchestrator's. */
export const RELEASE_REVIEW_VERDICTS = REVIEW_VERDICTS;
export type ReleaseReviewVerdict = ReviewVerdict;
export const RELEASE_REVIEW_SKIP_REASONS = ['policy_off'] as const;

/** Deployment operations run on their own queue and worker lane (ADR 0017). */
export const DEPLOYMENTS_QUEUE = 'deployments';

/** MCP connection and board jobs run on their own queue and worker lane (ADR 0019). */
export const INTEGRATIONS_QUEUE = 'integrations';
/** ADR 0020 (C-3): link and retarget jobs (JobKind `repository`) run on their own queue and worker lane. */
export const REPOSITORIES_QUEUE = 'repositories';
export const REPOSITORY_JOB_OPERATIONS = ['link', 'retarget'] as const;
export type RepositoryJobOperation = (typeof REPOSITORY_JOB_OPERATIONS)[number];
/** Attempts of one repository job; the last failed or reaped attempt applies the failure to the repository (REQ-36). */
export const REPOSITORY_JOB_MAX_ATTEMPTS = 3;

/** Production approval modes (ADR 0016); `risk_accepted` is the default. */
export const PRODUCTION_APPROVAL_MODES = ['always', 'risk_accepted', 'never'] as const;
export type ProductionApprovalMode = (typeof PRODUCTION_APPROVAL_MODES)[number];
export const APPROVER_ROLES = ['ADMIN', 'OWNER'] as const;
export type ApproverRole = (typeof APPROVER_ROLES)[number];
/** Why a `production_release` approval was asked (REQ-12, section 6 of the Phase 6 analysis). */
export const PRODUCTION_ASKED_BECAUSE = ['always', 'accepted_risk', 'open_release_defects'] as const;
export type ProductionAskedBecause = (typeof PRODUCTION_ASKED_BECAUSE)[number];
export const MAX_FIX_ROUNDS = 2;
export const MAX_RELEASE_WINDOWS = 14;
export const WEEKDAYS = ['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'] as const;
export type Weekday = (typeof WEEKDAYS)[number];

/** A UTC deploy window: `start` inclusive, `end` exclusive; `end < start` wraps past midnight and `days` name the start day. */
// Type aliases (not interfaces) so policies are assignable to Prisma JSON inputs.
export type ReleaseWindow = {
  days: Weekday[];
  start: string;
  end: string;
};

export type ReleasePolicy = {
  v: 1;
  enabled: boolean;
  productionApproval: ProductionApprovalMode;
  approverRole: ApproverRole;
  separationOfDuties: boolean;
  securityReview: boolean;
  qaVerification: boolean;
  maxFixRounds: number;
  freeze: { active: boolean; reason: string | null };
  windows: ReleaseWindow[];
};

export const DEFAULT_RELEASE_POLICY: ReleasePolicy = {
  v: 1,
  enabled: true,
  productionApproval: 'risk_accepted',
  approverRole: 'ADMIN',
  separationOfDuties: false,
  securityReview: true,
  qaVerification: true,
  maxFixRounds: 1,
  freeze: { active: false, reason: null },
  windows: [],
};

/** Run caps (ADR 0017): per project (default 2) and per organization (null: the worker's default, ceil(WORKER_CONCURRENCY / 2), S6-3). */
export const DEFAULT_MAX_CONCURRENT_RUNS_PER_PROJECT = 2;
export const MAX_RUN_CAP = 8;
/** Default of WORKER_MAX_RUNNING_ENVIRONMENTS, read by the worker (enforcement) and the API (requests, capacity line). */
export const DEFAULT_MAX_RUNNING_ENVIRONMENTS = 6;
/** Release candidate changelogs keep at most this many entries (with the total). */
export const MAX_CHANGELOG_ENTRIES = 200;
/** A release cut reads at most this many first-parent commits (the newest); older ones are counted, not read. */
export const RELEASE_LOG_MAX_COMMITS = 2000;
/** The production_release payload lists at most this many defects (with the total). */
export const PRODUCTION_RELEASE_MAX_LISTED_DEFECTS = 100;
/** A release image larger than this fails the package step (ADR 0015). */
export const RELEASE_IMAGE_MAX_BYTES = 1024 * 1024 * 1024;
/** Release reports are capped at 1 MB. */
export const RELEASE_REPORT_MAX_BYTES = 1024 * 1024;
/** Deployment logs are capped like check logs. */
export const DEPLOYMENT_LOG_MAX_BYTES = 256 * 1024;
