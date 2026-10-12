import { isCodingRole, LATER_PHASE_BLOCKED_REASONS, type AgentRole, type ProjectStatus, type RunDeferral, type RunFailureCategory, type RunStatus, type TaskStatus } from '@aico/shared';
import { releaseFailureText, type ReleaseFailureInput } from '../releases/format';
import { permissionWord, statusDetailShort } from '../github/format';
import { branchOr, formatLimit, incompatibleShort, latestOf, repositoryFailureText, stepLabel } from '../repositories/format';
import { type GuardrailReasonInput, guardrailReasonText } from '../runs/engineering';
import { formatResetUtc, providerWord, windowSentence } from '../usage/format';

export type StatusVariant = 'neutral' | 'outline' | 'success' | 'warning' | 'destructive';
export interface StatusBadge {
  label: string;
  variant: StatusVariant;
}

const PROJECT_STATUS: Record<ProjectStatus, StatusBadge> = {
  active: { label: 'In progress', variant: 'outline' },
  paused: { label: 'Paused', variant: 'warning' },
  cancelling: { label: 'Cancelling', variant: 'warning' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
  completed: { label: 'Completed', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
};

const TASK_STATUS: Record<TaskStatus, StatusBadge> = {
  pending: { label: 'Waiting', variant: 'neutral' },
  awaiting_approval: { label: 'Awaiting approval', variant: 'warning' },
  queued: { label: 'Queued', variant: 'neutral' },
  running: { label: 'Running', variant: 'outline' },
  succeeded: { label: 'Succeeded', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  blocked: { label: 'Blocked', variant: 'warning' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
};

const RUN_STATUS: Record<RunStatus, StatusBadge> = {
  queued: { label: 'Queued', variant: 'neutral' },
  running: { label: 'Running', variant: 'outline' },
  succeeded: { label: 'Succeeded', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  timed_out: { label: 'Timed out', variant: 'destructive' },
  // Phase 7 ux §1.7: the token limit, or a legacy daily cost limit.
  budget_exceeded: { label: 'Run limit reached', variant: 'warning' },
  cancelled: { label: 'Cancelled', variant: 'neutral' },
  needs_input: { label: 'Waiting for decision', variant: 'warning' },
  // Phase 7 ux §1.4: nothing failed, so neither warning nor destructive.
  deferred: { label: 'Waiting for usage window', variant: 'neutral' },
};

/** Unknown values (a newer API) render as a neutral badge with the raw value instead of crashing. */
function lookup<K extends string>(map: Record<K, StatusBadge>, value: string): StatusBadge {
  return Object.hasOwn(map, value) ? map[value as K] : { label: value, variant: 'neutral' };
}

export const projectStatusBadge = (status: string) => lookup(PROJECT_STATUS, status);
export const taskStatusBadge = (status: string) => lookup(TASK_STATUS, status);
export const runStatusBadge = (status: string) => lookup(RUN_STATUS, status);

/** Costs are the API's 6-decimal strings, shown verbatim (never parsed into a float). */
export function formatUsd(cost: string): string {
  return `$${cost}`;
}

const MICROS_PER_DOLLAR = 1_000_000n;

/** Exact sum of 6-decimal USD strings, computed in integer micro-dollars. */
export function sumUsd(costs: readonly string[]): string {
  let micros = 0n;
  for (const cost of costs) {
    const [whole = '0', fraction = ''] = cost.split('.');
    micros += BigInt(whole) * MICROS_PER_DOLLAR + BigInt(fraction.padEnd(6, '0').slice(0, 6));
  }
  return `${micros / MICROS_PER_DOLLAR}.${(micros % MICROS_PER_DOLLAR).toString().padStart(6, '0')}`;
}

/**
 * The API-equivalent sum of costs that may be unreported (Phase 7 ux §8.26): null when none was reported (Codex, or no
 * model call), `partial` when some were and others weren't (or an item was already partial).
 */
export function sumReportedUsd(items: readonly { cost: string | null; partial?: boolean }[]): { cost: string | null; partial: boolean } {
  const reported = items.flatMap((item) => (item.cost === null ? [] : [item.cost]));
  if (reported.length === 0) return { cost: null, partial: false };
  return { cost: sumUsd(reported), partial: reported.length < items.length || items.some((item) => item.partial === true) };
}

/** "API-equivalent $x" (or "… partial") for a task line; null, so the line omits it, when no run reported a cost. */
export function apiEquivalentLine(items: readonly { cost: string | null; partial?: boolean }[]): string | null {
  const { cost, partial } = sumReportedUsd(items);
  return cost === null ? null : `API-equivalent ${formatUsd(cost)}${partial ? ' partial' : ''}`;
}

/** True when a finished run made no model call (no tokens, no reported cost): its cost reads "No model call". */
export function madeNoModelCall(run: { status: string; inputTokens: number; outputTokens: number; costUsd: string | null }): boolean {
  return run.status !== 'running' && run.status !== 'queued' && run.inputTokens === 0 && run.outputTokens === 0 && run.costUsd === null;
}

/** A run's own cost plus its nested review runs' (engineering and release runs). */
export const runCostItems = (runs: readonly { costUsd: string | null; costPartial: boolean; reviewCostUsd?: string }[]) =>
  runs.flatMap((run) => [{ cost: run.costUsd, partial: run.costPartial }, ...(run.reviewCostUsd === undefined ? [] : [{ cost: run.reviewCostUsd }])]);

const tokenFormat = new Intl.NumberFormat('en-US');
export function formatTokens(count: number): string {
  return tokenFormat.format(count);
}

/** "42 s" or "2 min 5 s"; "Running" while running; null when the timestamps were not recorded. */
export function formatDuration(run: { status: string; startedAt: string | null; finishedAt: string | null }): string | null {
  if (run.status === 'running') return 'Running';
  if (!run.startedAt || !run.finishedAt) return null;
  const seconds = Math.max(0, Math.round((Date.parse(run.finishedAt) - Date.parse(run.startedAt)) / 1000));
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

const FAILURE_TEXT: Record<RunFailureCategory, string> = {
  model_error: 'The model call failed.',
  tool_error: 'The run failed.',
  timeout: 'The run took too long and was stopped.',
  validation_error: 'The agent’s answer didn’t match the required format, even after one correction request.',
  policy_violation: 'The run was refused: the assigned agent wasn’t allowed to run.',
  cancelled_by_owner: 'The project was cancelled, so the run was stopped.',
  storage_error:
    'A stored document couldn’t be read or saved, so the run stopped and its output wasn’t used. Any model calls it made are included in the usage.',
  // Only on deferred runs, which are explained by deferralExplanation; never "Why it failed".
  provider_rate_limited: 'An AI subscription’s usage limit was reached.',
};

/** `storage_error` told apart by the run's `storageFailure` (ux spec §2.3); never a key, path or hash. */
const STORAGE_FAILURE_TEXT: Record<string, string> = {
  input_integrity:
    'A document this task needed failed its integrity check or is missing, so the run stopped before any model call. No usage was recorded.',
  write_failed:
    'The agent’s document couldn’t be saved, so its output wasn’t used. The model calls it made still count toward your subscription and are included in the usage. Retrying runs the task again.',
};

const STOPPED_BY_CANCEL = 'Why it stopped: the project was cancelled, so the run was stopped and its output wasn’t used.';
/** A call stopped mid-way by a cancel has no reported cost (A-3); never estimated. */
export const STOPPED_CALL_COST =
  'The cost shown covers completed model calls only. One call was stopped mid-way; its cost isn’t known and isn’t included.';

/** Where the run's task stands now, for the retry tail of an engineering failure (Phase 4 ux §9.2). */
export interface FailureContext {
  role?: AgentRole | undefined;
  /** Only the task's latest run says what happens next. */
  latest?: boolean;
  taskStatus?: string;
  /** Phase 5: a nested review run (`security_review`, `qa_review`) words its failures as a review's. */
  purpose?: string;
  /** The task's blocked reason, when it is blocked (Phase 5 `review_unavailable` wording). */
  blockedReason?: string | null;
  /** Attempts the task has made so far, and its limit. */
  attempts?: number;
  maxAttempts?: number;
  manage?: boolean;
  /** Phase 6: facts of a release run's release (commit, previous production tag, decision), for its failure text. */
  release?: Omit<ReleaseFailureInput, 'failureDetail' | 'manage'>;
  /** ADR 0020: the project's repository, so failures name its target branch and GitHub owner (ux §1.7, §13). */
  repository?: { id: string; targetBranch: string; githubOwner: string | null; origin?: string } | null;
  /** Phase 7: the run's agent, for the Codex refusal ("Move {agent} to a Claude model"). */
  agentName?: string;
  /** Phase 7: the task's pull request was closed (a deferred coding run's next attempt starts from main, edge 7). */
  pullRequestClosed?: boolean;
  /** Phase 7: the clock for reset times ("14:00 UTC" today, "Mon 14:00 UTC" otherwise). */
  now?: Date;
}

/** The project's target branch for failure copy: its name, or "the target branch" (§13). */
const targetOf = (context: FailureContext | undefined) => branchOr(context?.repository?.targetBranch);
const latestTarget = (context: FailureContext | undefined) => latestOf(context?.repository?.targetBranch);

/** "The task runs again automatically (attempt n of max)." / "No attempts are left. …"; empty when not the latest run. */
function retryTail(context: FailureContext | undefined, conflict = false): string {
  if (!context?.latest) return '';
  if (context.taskStatus === 'queued' || context.taskStatus === 'pending') {
    if (conflict) return ` It runs again from ${latestTarget(context)} as a new attempt.`;
    const next = (context.attempts ?? 0) + 1;
    const max = context.maxAttempts;
    return ` The task runs again automatically (attempt ${next}${max !== undefined && next <= max ? ` of ${max}` : ''}).`;
  }
  if (context.taskStatus === 'failed') {
    if (conflict) return ' No attempts are left, so the task failed.';
    return context.manage ? ' No attempts are left. An owner or admin can retry the task.' : ' No attempts are left.';
  }
  return '';
}

/** Engineering failures told apart by `failureDetail` (Phase 4 ux §9.1–9.2); null for other details. */
function engineeringFailureText(
  run: {
    failureDetail?: string | null;
    failureCategory?: string | null;
    failureMessage: string | null;
    guardrailReasons?: readonly GuardrailReasonInput[];
    failedStep?: string | null;
    failureReason?: string | null;
    failurePermission?: string | null;
    incompatibleReason?: string | null;
    connectionStatusDetail?: string | null;
  },
  context: FailureContext | undefined,
): string | null {
  const target = targetOf(context);
  const owner = context?.repository?.githubOwner ?? null;
  const manageTail = (text: string) => (context?.manage ? text : '');
  // The step comes from the contract's `failedStep`; the message is shown only as "Details".
  const step = run.failedStep ? stepLabel(run.failedStep) : null;
  switch (run.failureDetail) {
    case 'guardrail_rejected':
      return `The agent’s change was rejected before it was committed, even after one correction: ${guardrailReasonText(run.guardrailReasons ?? [])}. Nothing was pushed, so ${target} is unchanged. Retrying runs the task again from ${latestTarget(context)}.`;
    case 'checks_failed': {
      const lead = step ? `${step} failed` : 'A check failed';
      return `${lead} on the agent’s change, and failed again after one correction. Nothing was merged.${retryTail(context)}`;
    }
    case 'check_infrastructure':
      if (run.failedStep === 'audit') return `The dependency audit couldn’t reach the package registry and no recent saved result exists. Nothing was merged.${retryTail(context)}`;
      return `${step ?? 'A check'} couldn’t run (the package registry or container runtime was unavailable). Nothing was merged.${retryTail(context)}`;
    case 'merge_conflict':
      return `The change conflicted with work merged into ${target} while this task ran, so its pull request was closed.${retryTail(context, true)}`;
    case 'provider_unavailable':
      return `The Git provider didn’t respond or asked to slow down. Nothing was merged.${retryTail(context)}`;
    case 'provider_refused':
      if (run.failureReason === 'branch_exists') {
        return `A branch with this run’s name already exists in the repository and this run didn’t create it, so the agent’s work wasn’t pushed over it. Nothing was overwritten.${manageTail(' Rename or delete that branch on GitHub, then retry the task.')}`;
      }
      return `GitHub refused access to this repository: the token may not include it, or it lacks a permission. Nothing was pushed.${manageTail(' Check the connection in Settings → Integrations, then retry the task.')}`;
    case 'provider_not_found':
      return `GitHub couldn’t find this repository under ${owner ?? 'its GitHub owner'}: it may have been deleted or moved, or the token can’t reach it.`;
    case 'branch_protection_unavailable':
      return `${repositoryFailureText('branch_protection_unavailable', { origin: 'created', target })} Start a new project, or link a repository whose target branch can be protected.`;
    case 'github_not_connected':
      return `GitHub isn’t connected for ${owner ?? 'this repository’s GitHub owner'}, so the agent couldn’t reach the repository. Nothing was pushed.${manageTail(' Connect GitHub in Settings → Integrations, then retry the task.')}`;
    case 'github_connection_invalid':
      return `The GitHub connection stopped working${run.connectionStatusDetail ? ` (${statusDetailShort(run.connectionStatusDetail, owner ?? 'the GitHub owner')})` : ''}, so the run stopped. Nothing was pushed.${manageTail(' Fix the connection in Settings → Integrations, then retry the task.')}`;
    case 'github_permission_missing': {
      const permission = permissionWord(run.failurePermission);
      return `GitHub refused because the token lacks ${permission ? `the ${permission}` : 'a required'} permission. Nothing was pushed.${manageTail(' Add it to the token on GitHub, choose Verify again in Settings → Integrations, then retry the task.')}`;
    }
    case 'target_branch_missing':
      return `The target branch ${target} no longer exists on GitHub, so the agent had nothing to start from. Nothing was pushed.${manageTail(` On the repository page, set another branch as the agent base or create ${target} again, then retry the task.`)}`;
    case 'link_incompatible':
      return `The linked repository didn’t pass its check${run.incompatibleReason ? ` (${incompatibleShort(run.incompatibleReason)})` : ''}, so no agent can work in it. Nothing was pushed.${manageTail(' Fix it on GitHub and choose Check again on the repository page, or remove the link; then retry the task.')}`;
    case 'repository_not_adopted':
      return 'A repository with this name already exists and wasn’t created by AI Company, so it wasn’t used. Rename or remove it, then retry.';
    case 'provider_mismatch':
      return 'This project’s repository was created with a different Git provider than the worker now uses. Switch the worker back to that provider, or ask an admin to move the repository.';
    case 'sandbox_unavailable':
      return `The isolated container for checks couldn’t start on the worker. Nothing was merged.${retryTail(context)}`;
    case 'review_unavailable':
      if (context?.taskStatus === 'blocked' && context.blockedReason === 'org_budget_exceeded') {
        return 'The organization had reached its daily cost limit before a review could start, which no longer applies. Nothing was merged. Retry the task to run it.';
      }
      if (context?.taskStatus === 'blocked') {
        const lead = 'No enabled Security or QA agent could review the change (missing, disabled, suspended or archived), so the run stopped. Nothing was merged.';
        return context.manage ? `${lead} Register or enable one, then retry the task.` : lead;
      }
      if (run.failureCategory === 'validation_error') {
        return `The change couldn’t be reviewed: it was too large to review, or a review’s output was invalid. Nothing was merged. Retrying runs the task again from ${latestTarget(context)}.`;
      }
      return `A review agent didn’t respond or its model call failed. Nothing was merged.${retryTail(context)}`;
    case 'review_invalid':
      return `A review agent’s output was invalid even after one correction, so the review couldn’t be used and the pull request was closed. Nothing was merged. Retrying runs the task again from ${latestTarget(context)}.`;
    case 'provider_unsupported_for_purpose': {
      // Phase 7 ux §1.5 (A-1): Codex runs plan only until its sandbox is confined to the workspace.
      const agent = context?.agentName ?? 'the agent';
      const reviewing = isReviewPurpose(context?.purpose) || context?.purpose === 'release_security_review' || context?.purpose === 'release_qa_verification';
      const work = reviewing ? 'can’t review code yet' : 'can’t read or change code yet';
      return `Codex agents ${work} on this computer, so no model call was made and retrying won’t help. Move ${agent} to a Claude model with a new version, then retry the task.`;
    }
    case 'gate_rejected':
      return `An owner or admin rejected the quality gate. The pull request was closed and its open defects were marked obsolete. Retrying runs the task again from ${latestTarget(context)}.`;
    default:
      return null;
  }
}

/** Category fallbacks for engineering runs without a `failureDetail` (Phase 4 ux §9.4). */
function engineeringCategoryText(category: string | null, run: { runTimeoutSeconds?: number | null }, role: AgentRole | undefined): string | null {
  if (category === 'tool_error') return 'A step outside the model failed: preparing the workspace, running checks, or talking to the Git provider.';
  if (!role || !isCodingRole(role)) return null;
  if (category === 'validation_error') return 'The agent’s change didn’t pass the change rules or the required format, even after one correction.';
  if (category === 'timeout') {
    const limit = run.runTimeoutSeconds ? ` (${formatLimit(run.runTimeoutSeconds)})` : '';
    return `The coding run took longer than its time limit${limit} and was stopped. Its container was stopped and its workspace removed.`;
  }
  return null;
}

/** The explanation row under a failed, timed-out, run-limit-stopped or deferred run; null for other runs. */
export function failureExplanation(
  run: {
    status: string;
    failureCategory: string | null;
    failureMessage: string | null;
    costUnknown?: boolean;
    storageFailure?: string | null;
    failureDetail?: string | null;
    guardrailReasons?: readonly GuardrailReasonInput[];
    runTimeoutSeconds?: number | null;
    failedStep?: string | null;
    failureReason?: string | null;
    failurePermission?: string | null;
    incompatibleReason?: string | null;
    connectionStatusDetail?: string | null;
    deferral?: RunDeferral | null;
  },
  context?: FailureContext,
): string | null {
  if (run.failureCategory === 'cancelled_by_owner') return run.costUnknown ? `${STOPPED_BY_CANCEL} ${STOPPED_CALL_COST}` : STOPPED_BY_CANCEL;
  // A review run stopped by the system (its sibling review failed): the API's user-safe message says why.
  if (run.status === 'cancelled' && run.failureCategory === null && run.failureMessage) return `Why it stopped: ${run.failureMessage}`;
  if (isReviewPurpose(context?.purpose) && run.status === 'failed' && run.failureCategory === 'validation_error') {
    return `Why it failed: The review couldn’t be used: the change was too large to review, or the agent’s output didn’t match the required format even after one correction.${run.failureMessage ? ` Details: ${run.failureMessage}` : ''}`;
  }
  if (run.status === 'deferred') return deferralExplanation(run.deferral ?? null, context);
  if (run.status === 'budget_exceeded') return 'Stopped by a run limit: the agent’s tokens per run, or a daily cost limit before those were removed. The output was not used.';
  if (run.status !== 'failed' && run.status !== 'timed_out') return null;
  const category = run.failureCategory;
  // Phase 7 ux §1.5 (REQ-29): the API's own sentence names the missing CLI; it is the whole explanation.
  if (category === 'model_error' && run.failureMessage && /\bCLI was not found on the worker host\b/.test(run.failureMessage)) return `Why it failed: ${run.failureMessage}`;
  const release = releaseFailureText({
    ...context?.release,
    failureDetail: run.failureDetail,
    step: context?.release?.step ?? run.failedStep ?? null,
    manage: context?.manage ?? false,
    targetBranch: context?.repository?.targetBranch ?? null,
  });
  if (release) return `Why it failed: ${release}${run.failureMessage ? ` Details: ${run.failureMessage}` : ''}`;
  const storage = category === 'storage_error' && run.storageFailure && Object.hasOwn(STORAGE_FAILURE_TEXT, run.storageFailure) ? STORAGE_FAILURE_TEXT[run.storageFailure] : undefined;
  const text =
    engineeringFailureText(run, context) ??
    storage ??
    engineeringCategoryText(category, run, context?.role) ??
    (category !== null && Object.hasOwn(FAILURE_TEXT, category) ? FAILURE_TEXT[category as RunFailureCategory] : 'The run failed.');
  return `Why it failed: ${text}${run.failureMessage ? ` Details: ${run.failureMessage}` : ''}`;
}

const INTEGRATIONS_FAILURES = new Set(['github_not_connected', 'github_connection_invalid', 'github_permission_missing']);

/**
 * The link after a GitHub failure's next step (GitHub connection ux §1.7), for Owners and Admins only: Settings →
 * Integrations, or the repository page's GitHub branches; null otherwise.
 */
export function failureLink(
  run: { status: string; failureDetail?: string | null; failureReason?: string | null },
  context: FailureContext | undefined,
): { href: string; label: string } | null {
  if (!context?.manage || (run.status !== 'failed' && run.status !== 'timed_out')) return null;
  const detail = run.failureDetail ?? null;
  if (detail === null) return null;
  if (INTEGRATIONS_FAILURES.has(detail) || (detail === 'provider_refused' && run.failureReason !== 'branch_exists')) {
    return { href: '/settings/integrations', label: 'Settings → Integrations' };
  }
  if ((detail === 'target_branch_missing' || detail === 'link_incompatible') && context.repository) {
    return {
      href: detail === 'target_branch_missing' ? `/repositories/${context.repository.id}#github-branches-heading` : `/repositories/${context.repository.id}#repository-status`,
      label: 'Open the repository page',
    };
  }
  return null;
}

/**
 * The explanation row of a `deferred` run (Phase 7 ux §7.3): it stopped on an exhausted usage window, nothing failed and
 * no attempt was spent. Never destructive wording.
 */
export function deferralExplanation(deferral: RunDeferral | null, context?: FailureContext): string {
  const closed = context?.pullRequestClosed ? ` Its pull request was closed; the next run starts again from ${latestTarget(context)}.` : '';
  if (deferral?.window && deferral.resetsAt) {
    const reset = formatResetUtc(deferral.resetsAt, context?.now ?? new Date());
    return `Why it stopped: ${providerWord(deferral.provider)}’s ${windowSentence(deferral.window)} reached its limit. Nothing failed and the attempt isn’t counted. The task runs again after the reset at ${reset}.${closed}`;
  }
  return `Why it stopped: an AI subscription’s usage limit was reached. Nothing failed and the attempt isn’t counted. The task runs again after the reset.${closed}`;
}

/** The explanation row of a `needs_input` run (§1.13); the count when known. */
export function needsInputExplanation(blocking?: number): string {
  const what = blocking === undefined ? 'blocking defects' : `${blocking} blocking ${blocking === 1 ? 'defect' : 'defects'}`;
  return `The run stopped with ${what} for an owner or admin to decide. It made no further model calls.`;
}

const isReviewPurpose = (purpose: string | undefined) => purpose === 'security_review' || purpose === 'qa_review';

const LATER_PHASE = new Set<string>(LATER_PHASE_BLOCKED_REASONS);
const LEGACY_PHASE_3 = 'role_not_runnable_until_phase_3';
const LEGACY_PHASE_4 = 'role_not_runnable_until_phase_4';

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

export interface OutcomeNote {
  tone: 'info' | 'destructive';
  text: string;
  /** Show "View this project’s artifacts" (the project produced at least one document). */
  artifactsLink: boolean;
  /** Show "Open the repository" (pull requests merged into its target branch). */
  repositoryLink?: boolean;
  /** Phase 5: links to the project's accepted and open defects. */
  defectLinks?: { accepted: boolean; open: boolean };
  /** Phase 6: "Open {finalTag}" → the release page. */
  releaseLink?: { releaseId: string; finalTag: string };
}

/** Phase 6 (§11.4): the project's release outcome, when it has a release task. */
export interface ReleaseOutcome {
  releaseId: string | null;
  finalTag: string | null;
  /** The release task failed for this reason (a release failure detail), if it did. */
  failureShort: string | null;
}

/** Phase 5 rows recorded before security and QA agents could run: retryable now (§9.4, REQ-17). */
const LEGACY_PHASE_5 = new Set(['role_not_runnable_until_phase_5', 'dependency_not_runnable_until_phase_5']);

function legacyPhase5Sentence(n: number): string {
  return `${plural(n, 'security or QA task was', 'security or QA tasks were')} recorded before those agents could run; an owner or admin can retry ${n === 1 ? 'it' : 'them'} now.`;
}

/** " {a} defects were accepted by an owner or admin. {o} lower-severity defects remain open." (§9.4). */
function defectSentences(defects: { accepted: number; open: number } | undefined): string {
  if (!defects) return '';
  const parts: string[] = [];
  if (defects.accepted > 0) parts.push(`${plural(defects.accepted, 'defect was', 'defects were')} accepted by an owner or admin.`);
  if (defects.open > 0) parts.push(`${plural(defects.open, 'lower-severity defect remains', 'lower-severity defects remain')} open.`);
  return parts.length > 0 ? ` ${parts.join(' ')}` : '';
}

interface OutcomeTask {
  status: string;
  blockedReason: string | null;
  artifacts?: readonly unknown[];
  id?: string;
  parentTaskId?: string | null;
  assigneeRole?: string;
  latestPullRequest?: { status: string } | null;
}

/** The static note shown once a project is completed or failed; null otherwise (the status banner covers the rest). */
export function outcomeNote(
  status: string,
  tasks: readonly OutcomeTask[],
  manage: boolean,
  defects?: { accepted: number; open: number },
  release?: ReleaseOutcome,
  /** ADR 0020: the project's target branch ("merged into {b}") and whether its repository was linked (no release). */
  repository?: { targetBranch: string; origin: string } | null,
): OutcomeNote | null {
  const artifactsLink = tasks.some((t) => (t.artifacts?.length ?? 0) > 0);
  if (status === 'completed' && release?.finalTag && release.releaseId) {
    const defectLinks = defects && (defects.accepted > 0 || defects.open > 0) ? { defectLinks: { accepted: defects.accepted > 0, open: defects.open > 0 } } : {};
    return {
      tone: 'info',
      text: `Completed: ${release.finalTag} is in production.${defectSentences(defects)}`,
      artifactsLink,
      repositoryLink: true,
      releaseLink: { releaseId: release.releaseId, finalTag: release.finalTag },
      ...defectLinks,
    };
  }
  if (status === 'failed' && release?.failureShort) {
    return { tone: 'destructive', text: `The release failed: ${release.failureShort}. An owner or admin can retry the release task.`, artifactsLink };
  }
  if (status === 'completed') {
    const defectText = defectSentences(defects);
    const defectLinks = defects && (defects.accepted > 0 || defects.open > 0) ? { defectLinks: { accepted: defects.accepted > 0, open: defects.open > 0 } } : {};
    const roleOf = new Map(tasks.filter((t) => t.id !== undefined).map((t) => [t.id, t.assigneeRole]));
    const rejected = tasks.filter((t) => t.status === 'cancelled' && t.blockedReason === 'plan_rejected');
    const technical = rejected.filter((t) => t.parentTaskId !== undefined && t.parentTaskId !== null && roleOf.get(t.parentTaskId) === 'ENGINEERING_LEAD');
    if (technical.length > 0) {
      return {
        tone: 'info',
        text: `Completed. The technical plan was rejected, so its ${plural(technical.length, 'engineering task', 'engineering tasks')} didn’t run. The planning documents are saved.`,
        artifactsLink,
      };
    }
    if (rejected.length > 0) {
      return {
        tone: 'info',
        text: `Completed. The CEO’s plan was rejected, so its ${plural(rejected.length, 'delegated task', 'delegated tasks')} didn’t run.`,
        artifactsLink,
      };
    }
    const waiting = tasks.filter((t) => t.status === 'blocked' && t.blockedReason !== null && LATER_PHASE.has(t.blockedReason));
    const n = waiting.length;
    const listed = n === 1 ? 'it’s' : 'they’re';
    const merged = tasks.filter((t) => t.latestPullRequest?.status === 'merged').length;
    const legacy5 = waiting.filter((t) => t.blockedReason !== null && LEGACY_PHASE_5.has(t.blockedReason)).length;
    const linkedNoRelease = tasks.some((t) => t.status === 'blocked' && t.blockedReason === 'release_needs_template_repository') ? ' Its repository was linked, so it has no release.' : '';
    if (merged > 0) {
      const legacy = legacy5 > 0 ? ` ${legacyPhase5Sentence(legacy5)}` : '';
      return {
        tone: 'info',
        text: `Completed. ${plural(merged, 'pull request', 'pull requests')} merged into ${branchOr(repository?.targetBranch)}.${legacy}${linkedNoRelease}${defectText}`,
        artifactsLink,
        repositoryLink: true,
        ...defectLinks,
      };
    }
    if (n === 0) return { tone: 'info', text: `Completed. Every task finished and its output was accepted.${defectText}`, artifactsLink, ...defectLinks };
    if (linkedNoRelease && waiting.every((t) => t.blockedReason === 'release_needs_template_repository')) {
      return { tone: 'info', text: `Completed.${linkedNoRelease}${defectText}`, artifactsLink, ...defectLinks };
    }
    if (waiting.every((t) => t.blockedReason === LEGACY_PHASE_3)) {
      return {
        tone: 'info',
        text: `Completed. ${plural(n, 'delegated task was', 'delegated tasks were')} recorded for roles that couldn’t run yet; ${listed} listed below as blocked.`,
        artifactsLink,
      };
    }
    const saved = artifactsLink ? 'The planning documents are saved, and ' : '';
    if (waiting.some((t) => t.blockedReason === LEGACY_PHASE_3 || t.blockedReason === LEGACY_PHASE_4)) {
      return {
        tone: 'info',
        text: `Completed. ${saved}${plural(n, 'task is', 'tasks are')} kept as a record: recorded before ${n === 1 ? 'its role' : 'their roles'} could run; ${listed} listed below as blocked.`,
        artifactsLink,
      };
    }
    return {
      tone: 'info',
      text: `Completed. ${saved}${legacyPhase5Sentence(n)}${defectText}`,
      artifactsLink,
      ...defectLinks,
    };
  }
  if (status === 'failed') {
    const failed = tasks.filter((t) => t.status === 'failed').length;
    const blocked = tasks.filter((t) => t.status === 'blocked' && !(t.blockedReason !== null && LATER_PHASE.has(t.blockedReason))).length;
    const failedPart = `${plural(failed, 'task', 'tasks')} failed`;
    const summary =
      failed > 0 && blocked > 0
        ? `${failedPart} and ${blocked} ${blocked === 1 ? 'is' : 'are'} blocked`
        : failed > 0
          ? failedPart
          : blocked > 0
            ? `${blocked} ${blocked === 1 ? 'task is' : 'tasks are'} blocked`
            : 'The project stopped';
    const next = manage ? 'Retry a task to continue this project.' : 'An owner or admin can retry failed tasks.';
    return { tone: 'destructive', text: `Failed. ${summary}. ${next}`, artifactsLink };
  }
  return null;
}

/** The id of a task block on the project page (target of in-page task links). */
export const taskAnchorId = (taskId: string) => `task-${taskId}`;
