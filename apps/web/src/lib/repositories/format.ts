import {
  CHECK_STEPS,
  PHASE4_CHECK_STEPS,
  type CheckRun,
  type CheckRunStatus,
  type CheckRunTrigger,
  type CheckStep,
  type CheckSummary,
  type DiffStat,
  type MergeState,
  type PullRequestStatus,
  type RepositoryStatus,
} from '@aico/shared';
import type { StatusBadge } from '../projects/format';

/**
 * One vocabulary for repositories, pull requests, checks and merge state (Phase 4 ux spec §1). Every status carries
 * its word, so nothing is conveyed by colour alone. Unknown values (a newer API) show as their raw value.
 */

function lookup<K extends string, V>(map: Record<K, V>, value: string): V | undefined {
  return Object.hasOwn(map, value) ? map[value as K] : undefined;
}

const REPOSITORY_STATUS: Record<RepositoryStatus, StatusBadge> = {
  provisioning: { label: 'Setting up', variant: 'outline' },
  ready: { label: 'Ready', variant: 'success' },
  failed: { label: 'Setup failed', variant: 'destructive' },
};

/**
 * The repository status word (GitHub connection ux §1.4): linked repositories and target changes get their own words,
 * so "Setting up" never claims a template is being copied. Created repositories keep the Phase 4 words.
 */
export function repositoryStatusBadge(status: string, origin?: string | null, pendingTargetBranch?: string | null): StatusBadge {
  if (status === 'provisioning' && pendingTargetBranch) return { label: 'Switching branch', variant: 'outline' };
  if (origin === 'linked') {
    if (status === 'provisioning') return { label: 'Checking', variant: 'outline' };
    if (status === 'failed') return { label: 'Check failed', variant: 'destructive' };
  }
  return lookup(REPOSITORY_STATUS, status) ?? { label: status, variant: 'neutral' };
}

/** "Created" / "Linked" (§1.3); the raw value for an unknown origin. Plain text, not a badge. */
export const originWord = (origin: string): string => (origin === 'created' ? 'Created' : origin === 'linked' ? 'Linked' : origin);

/** The About sentence for the origin (§1.3); null for an unknown origin. */
export function originSentence(origin: string, templateVersion: number | null): string | null {
  if (origin === 'created') return `Created by AI Company from the project template${templateVersion ? ` (version ${templateVersion})` : ''}.`;
  if (origin === 'linked') return 'An existing GitHub repository an owner or admin linked to this project.';
  return null;
}

/**
 * The branch a sentence is about (§13): the name when known, else "the target branch". Local and pre-existing
 * repositories have target `main`, so their copy reads exactly as before.
 */
export const branchOr = (name: string | null | undefined, fallback = 'the target branch'): string => (name ? name : fallback);
/** "the latest {b}", or "the latest commit of the target branch" when the name is unknown. */
export const latestOf = (name: string | null | undefined): string => (name ? `the latest ${name}` : 'the latest commit of the target branch');

const INCOMPATIBLE: Record<string, { sentence: (target: string) => string; short: string }> = {
  no_package_json: { sentence: (t) => `There’s no package.json at the root of ${t}. AI Company works only with npm projects.`, short: 'no package.json' },
  package_json_invalid: { sentence: (t) => `The package.json at the root of ${t} isn’t valid JSON, or is larger than 1 MB.`, short: 'package.json can’t be read' },
  no_lockfile: {
    sentence: (t) => `There’s no package-lock.json at the root of ${t}. Run npm install, commit the lockfile, then check again.`,
    short: 'no package-lock.json',
  },
  not_npm: {
    sentence: () => 'The repository uses pnpm or Yarn: it has their lockfile but no package-lock.json. AI Company installs with npm only.',
    short: 'uses pnpm or Yarn',
  },
  missing_script_build: { sentence: () => 'package.json has no build script. An agent’s change must build before it merges.', short: 'no build script' },
  missing_script_test: { sentence: () => 'package.json has no test script. An agent’s change must pass its tests before it merges.', short: 'no test script' },
};

/** Why a linked repository failed its compatibility check (§1.5). */
export function incompatibleSentence(reason: string | null, target: string): string {
  return reason && Object.hasOwn(INCOMPATIBLE, reason) ? (INCOMPATIBLE[reason] as (typeof INCOMPATIBLE)[string]).sentence(target) : 'The repository didn’t pass the compatibility check.';
}
export function incompatibleShort(reason: string | null): string {
  return reason && Object.hasOwn(INCOMPATIBLE, reason) ? (INCOMPATIBLE[reason] as (typeof INCOMPATIBLE)[string]).short : 'check failed';
}

/** Provider badges are outline and never tinted (§1.2). */
export function providerBadge(provider: string): { label: string; title?: string } {
  if (provider === 'local') return { label: 'Local', title: 'Stored by the AI Company worker on its own machine' };
  if (provider === 'github') return { label: 'GitHub' };
  return { label: provider };
}

const PULL_REQUEST_STATUS: Record<PullRequestStatus, StatusBadge> = {
  open: { label: 'Open', variant: 'outline' },
  merged: { label: 'Merged', variant: 'success' },
  closed: { label: 'Closed', variant: 'neutral' },
};
export const pullRequestStatusBadge = (status: string): StatusBadge => lookup(PULL_REQUEST_STATUS, status) ?? { label: status, variant: 'neutral' };
/** "open", "merged", "closed" inside a sentence or a branch row. */
export const pullRequestStatusWord = (status: string): string => pullRequestStatusBadge(status).label.toLowerCase();

const STEP_LABELS: Record<CheckStep, string> = {
  install: 'Install',
  build: 'Build',
  lint: 'Lint',
  test: 'Test',
  audit: 'Dependency audit',
  secrets: 'Secret scan',
  package: 'Image',
  smoke: 'Smoke tests',
};
export const stepLabel = (step: string): string => lookup(STEP_LABELS, step) ?? step;

const CHECK_STATUS: Record<CheckRunStatus, StatusBadge> = {
  passed: { label: 'Passed', variant: 'success' },
  failed: { label: 'Failed', variant: 'destructive' },
  timed_out: { label: 'Timed out', variant: 'destructive' },
  error: { label: 'Couldn’t run', variant: 'warning' },
  skipped: { label: 'Skipped', variant: 'neutral' },
};
export const checkStatusBadge = (status: string): StatusBadge => lookup(CHECK_STATUS, status) ?? { label: status, variant: 'neutral' };

/** "failed", "timed out", "couldn’t run": a non-passed step's verb inside a sentence. */
const failureVerb = (status: string) => (status === 'timed_out' ? 'timed out' : status === 'error' ? 'couldn’t run' : 'failed');

/** "5 min", "60 min", "45 s", "1 min 30 s": a time limit given in seconds. */
export function formatLimit(seconds: number): string {
  if (seconds < 60) return `${seconds} s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest === 0 ? `${minutes} min` : `${minutes} min ${rest} s`;
}

/** "42 s", "2 min 5 s" (the run-duration style), "under 1 s" for sub-second steps. */
export function formatStepDuration(ms: number): string {
  if (ms < 1000) return 'under 1 s';
  const seconds = Math.round(ms / 1000);
  return seconds < 60 ? `${seconds} s` : `${Math.floor(seconds / 60)} min ${seconds % 60} s`;
}

/** "12 KB", "256 KB" (1 KB = 1024 bytes, rounded up); small logs in bytes. */
export function formatBytes(bytes: number): string {
  if (bytes < 1024) return `${bytes} ${bytes === 1 ? 'byte' : 'bytes'}`;
  return `${Math.ceil(bytes / 1024)} KB`;
}

const MEBIBYTE = 1024 * 1024;

/** "1 MB", "400 KB": a size limit, in MB when it is a whole number of mebibytes, otherwise like formatBytes. */
export function formatSizeLimit(bytes: number): string {
  return bytes >= MEBIBYTE && bytes % MEBIBYTE === 0 ? `${bytes / MEBIBYTE} MB` : formatBytes(bytes);
}

/** The first 7 characters of a commit SHA. */
export const shortSha = (sha: string): string => sha.slice(0, 7);

/**
 * The muted line under a non-passed step on the PR page (§1.4); null for passed and unknown statuses. A timed-out step
 * names the time it actually got (`timeoutSeconds`, less than the limit when the run's deadline was nearer) and the
 * configured limit (`stepLimitSeconds`).
 */
export function checkExplanation(run: { status: string; exitCode: number | null; timeoutSeconds: number | null; stepLimitSeconds: number | null }): string | null {
  switch (run.status) {
    case 'failed':
      return run.exitCode === null ? 'The step failed.' : `Exited with code ${run.exitCode}.`;
    case 'timed_out':
      if (!run.timeoutSeconds) return 'Stopped because it ran too long.';
      return run.stepLimitSeconds
        ? `Stopped after ${formatLimit(run.timeoutSeconds)}: each step may run for at most ${formatLimit(run.stepLimitSeconds)}.`
        : `Stopped after ${formatLimit(run.timeoutSeconds)}.`;
    case 'error':
      return 'The step couldn’t run, for example because the package registry or the container runtime was unavailable. This doesn’t mean the code is wrong; the task is retried.';
    default:
      return null;
  }
}

/** Checks a merged or closed pull request never finished (`not_run`): neutral words, never a failure. */
const CHECKS_NOT_RUN = { label: 'Not run', description: 'Checks did not finish before this pull request was merged or closed.' } as const;

/**
 * The check summary of one head commit (§1.5): short phrases with a status word, first match wins. `not_run` comes
 * before "running", so an old closed pull request never reads as running while its task runs again.
 */
export function checkSummaryText(summary: CheckSummary, running: boolean): string {
  const failing = summary.steps.find((s) => s.status === 'failed' || s.status === 'timed_out');
  if (failing) return `Checks failed: ${stepLabel(failing.step)}`;
  const broken = summary.steps.find((s) => s.status === 'error');
  if (broken) return `Checks couldn’t run: ${stepLabel(broken.step)}`;
  const total = summary.steps.length;
  const done = summary.steps.filter((s) => s.status !== null).length;
  if (done === total && summary.steps.every((s) => s.status === 'passed' || s.status === 'skipped')) return 'Checks passed';
  if (summary.state === 'not_run') return CHECKS_NOT_RUN.label;
  if (running && done < total) return `Checks running (${done} of ${total} done)`;
  if (done === 0) return 'No checks yet';
  return `Checks incomplete (${done} of ${total})`;
}

/** The muted reason shown with the summary text; null except for `not_run`. */
export function checkSummaryDescription(summary: CheckSummary): string | null {
  return summary.state === 'not_run' ? CHECKS_NOT_RUN.description : null;
}

const MERGE_SHORT: Record<MergeState, string | ((base: string) => string)> = {
  checks_running: 'Checks running',
  fixing: 'Fixing a failed check',
  waiting_for_dependencies: 'Waiting for dependencies',
  waiting_for_merge: 'Waiting for another merge',
  rebasing: (base) => `Updating with ${base}`,
  rerunning_checks: 'Re-running checks',
  merged: 'Merged',
  closed_conflict: (base) => `Closed: conflicted with ${base}`,
  closed_cancelled: 'Closed: project cancelled',
  closed_failed: 'Closed: run failed',
  closed: 'Closed',
  scanning: 'Scanning',
  reviewing: 'In review',
  remediating: 'Fixing review findings',
  awaiting_decision: 'Waiting for a decision',
  closed_gate_rejected: 'Closed: quality gate rejected',
};
/** The short merge-state word used in lists, the board and the project page (§1.6), naming the pull request's base branch. */
export function mergeShort(state: string, baseBranch?: string | null): string {
  const entry = lookup(MERGE_SHORT, state);
  if (entry === undefined) return state;
  return typeof entry === 'function' ? entry(branchOr(baseBranch)) : entry;
}

const stepRank = (step: string) => {
  const index = (CHECK_STEPS as readonly string[]).indexOf(step);
  return index < 0 ? CHECK_STEPS.length : index;
};

export interface CheckGroup {
  headSha: string;
  /** Install, Build, Test order; at most the rows that were recorded (a step that never ran has no row). */
  runs: CheckRun[];
  /** Why this head was checked: the first commit, the agent's fix, or an update with main. */
  trigger: CheckRunTrigger;
  /** When its first row was recorded. */
  createdAt: string;
}

/** Check runs grouped by head commit, newest group first (§5.4). Keys stay the CheckRun ids, so focus survives refreshes. */
export function groupChecksByHead(runs: readonly CheckRun[]): CheckGroup[] {
  const groups = new Map<string, CheckGroup>();
  for (const run of [...runs].sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))) {
    const group = groups.get(run.headSha);
    if (group) group.runs.push(run);
    else groups.set(run.headSha, { headSha: run.headSha, runs: [run], trigger: run.trigger, createdAt: run.createdAt });
  }
  return [...groups.values()]
    .map((group) => ({ ...group, runs: [...group.runs].sort((a, b) => stepRank(a.step) - stepRank(b.step) || a.createdAt.localeCompare(b.createdAt)) }))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt));
}

/**
 * "(current)", "(after updating with {base})", "(after the agent’s fix)", "(after fix round r)", "(after the quality gate
 * was accepted)", combined for the newest group; null for none.
 */
export function checkGroupQualifier(input: { trigger: string; newest: boolean; prStatus: string; round?: number; baseBranch?: string | null }): string | null {
  const parts: string[] = [];
  if (input.newest && input.prStatus !== 'closed') parts.push('current');
  if (input.trigger === 'rebased') parts.push(`after updating with ${branchOr(input.baseBranch)}`);
  else if (input.trigger === 'corrected') parts.push('after the agent’s fix');
  else if (input.trigger === 'remediation') parts.push(input.round ? `after fix round ${input.round}` : 'after a fix round');
  else if (input.trigger === 'resumed') parts.push('after the quality gate was accepted');
  return parts.length > 0 ? `(${parts.join(', ')})` : null;
}

const lowerSteps = (steps: readonly string[]) => {
  const words = steps.map((step) => stepLabel(step).toLowerCase());
  const sentence = words.length <= 1 ? (words[0] ?? '') : `${words.slice(0, -1).join(', ')} and ${words.at(-1)}`;
  return sentence.charAt(0).toUpperCase() + sentence.slice(1);
};

const notPassed = (status: string) => status !== 'passed' && status !== 'skipped';

/**
 * "Build and test didn’t run because install failed." when a step stopped the group; null otherwise. `steps` is the
 * pull request's step list (Phase 4 pull requests: install, build, test).
 */
export function notRunLine(groupRuns: readonly CheckRun[], steps: readonly CheckStep[] = PHASE4_CHECK_STEPS): string | null {
  const stopped = groupRuns.find((run) => notPassed(run.status));
  if (!stopped) return null;
  const recorded = new Set(groupRuns.map((run) => run.step));
  const missing = steps.filter((step) => stepRank(step) > stepRank(stopped.step) && !recorded.has(step));
  if (missing.length === 0) return null;
  return `${lowerSteps(missing)} didn’t run because ${stepLabel(stopped.step).toLowerCase()} ${failureVerb(stopped.status)}.`;
}

/** "{Next step} is running." / "Checks are starting." while the task's run is running and the group is incomplete. */
export function runningLine(groupRuns: readonly CheckRun[], running: boolean, steps: readonly CheckStep[] = PHASE4_CHECK_STEPS): string | null {
  if (!running || groupRuns.some((run) => notPassed(run.status))) return null;
  const recorded = new Set(groupRuns.map((run) => run.step));
  const next = steps.find((step) => !recorded.has(step));
  if (!next) return null;
  return groupRuns.length === 0 ? 'Checks are starting.' : `${stepLabel(next)} is running.`;
}

const plural = (count: number, one: string, many: string) => `${count} ${count === 1 ? one : many}`;

/** "{n} files · {a} lines added · {d} lines removed", counted by the app from the system's diff stats (§5.5). */
export function diffIntro(stats: readonly DiffStat[]): string {
  const added = stats.reduce((sum, s) => sum + s.additions, 0);
  const removed = stats.reduce((sum, s) => sum + s.deletions, 0);
  return `${plural(stats.length, 'file', 'files')} · ${plural(added, 'line', 'lines')} added · ${plural(removed, 'line', 'lines')} removed`;
}

const CHANGE_WORDS: Record<string, string> = { added: 'Added', modified: 'Changed', deleted: 'Deleted', renamed: 'Renamed' };
export const changeWord = (change: string): string => lookup(CHANGE_WORDS, change) ?? change;

export interface MergeStep {
  label: string;
  state: string;
  /** The step in progress (rendered `font-medium`). */
  current: boolean;
}

export interface MergePathInput {
  status: string;
  mergeState: string;
  checkRuns: readonly CheckRun[];
  dependencies: readonly { status: string }[];
  /** Phase 5 (absent or true: the Phase 4 checks step). */
  prePhase5?: boolean;
  mergeReady?: boolean;
  acceptedGate?: { defectCount: number } | null;
  remediationRounds?: number;
  maxRounds?: number | null;
  /** Any required gate failed, timed out or couldn’t run (Phase 5). */
  gateStopped?: boolean;
  /** The branch it merges into (ADR 0018); "the target branch" when unknown. */
  baseBranch?: string | null;
}

/** Step 1 for a Phase 5 pull request (§1.10): "Quality gate passes". */
function qualityGateStep(input: MergePathInput): string {
  const accepted = input.acceptedGate ? 'Done — accepted by an owner or admin' : 'Done';
  if (input.status === 'merged') return accepted;
  if (input.mergeState === 'closed_gate_rejected') return 'Rejected';
  if (input.mergeState === 'awaiting_decision') return 'Waiting for a decision';
  if (input.mergeState === 'remediating') {
    const round = Math.max(input.remediationRounds ?? 0, 1);
    return input.maxRounds ? `Fixing (round ${round} of ${input.maxRounds})` : `Fixing (round ${round})`;
  }
  if (input.mergeReady) return accepted;
  if (input.status === 'closed') return input.gateStopped ? 'Failed' : 'Not started';
  return 'In progress';
}

/**
 * The four steps to merge (§5.3), derived from recorded data only: checks (Phase 5: the quality gate), dependency
 * tasks, the update with the base branch, the merge. Closed pull requests show the steps they reached and "Not merged".
 */
export function mergePath(input: MergePathInput): MergeStep[] {
  const merged = input.status === 'merged';
  const closed = input.status === 'closed';
  const phase5 = input.prePhase5 === false;

  let checks: string;
  if (phase5) {
    checks = qualityGateStep(input);
  } else {
    const groups = groupChecksByHead(input.checkRuns);
    const anyPassed = groups.some((g) => PHASE4_CHECK_STEPS.every((step) => g.runs.some((run) => run.step === step && run.status === 'passed')));
    const currentFailed = groups[0]?.runs.some((run) => notPassed(run.status)) ?? false;
    if (merged || anyPassed) checks = 'Done';
    else if (closed) checks = input.checkRuns.some((run) => notPassed(run.status)) ? 'Failed' : 'Not started';
    else if (input.checkRuns.length === 0) checks = input.mergeState === 'checks_running' || input.mergeState === 'fixing' ? 'In progress' : 'Not started';
    else checks = currentFailed && input.mergeState !== 'fixing' && input.mergeState !== 'checks_running' ? 'Failed' : 'In progress';
  }
  const checksDone = checks.startsWith('Done');

  let dependencies: string;
  if (input.dependencies.length === 0) dependencies = 'Done — no dependencies';
  else if (merged || input.dependencies.every((d) => d.status === 'succeeded')) dependencies = 'Done';
  else dependencies = checksDone && !closed ? 'Waiting' : 'Not started';

  let upToDate: string;
  if (merged) upToDate = 'Done';
  else if (!closed && (input.mergeState === 'rebasing' || input.mergeState === 'rerunning_checks')) upToDate = 'In progress';
  else upToDate = 'Not started';

  const merge = merged ? 'Done' : closed ? 'Not merged' : 'Not yet';
  const steps: [string, string][] = [
    [phase5 ? 'Quality gate passes' : 'Checks pass on the branch', checks],
    ['Tasks it depends on are merged', dependencies],
    [`Branch is up to date with ${branchOr(input.baseBranch)}`, upToDate],
    [`Merged into ${branchOr(input.baseBranch)}`, merge],
  ];
  const current = (state: string) => state === 'In progress' || state === 'Waiting' || state.startsWith('Fixing') || state === 'Waiting for a decision';
  return steps.map(([label, state]) => ({ label, state, current: current(state) }));
}

const REPOSITORY_FAILURES: Record<string, string> = {
  provider_refused: 'GitHub refused access to this repository. The token may not include it (“Only select repositories”), or it lacks a permission.',
  provider_unavailable: 'GitHub didn’t respond or asked to slow down.',
  repository_not_adopted: 'A repository with this name already exists and wasn’t created by AI Company, so it wasn’t used.',
  provider_mismatch: 'This project’s repository was created with a different Git provider than the worker now uses.',
};

/** What a repository failure sentence may name (GitHub connection ux §1.6). */
export interface RepositoryFailureContext {
  origin?: string | null;
  /** The target branch name. */
  target?: string | null;
  githubOwner?: string | null;
  incompatibleReason?: string | null;
  /** The connection's short reason (§1.1) when known. */
  connectionShort?: string | null;
}

/** Why a repository couldn't be set up or checked (§1.6): the first sentence of the failure, or a generic one. */
export function repositoryFailureText(detail: string | null, context: RepositoryFailureContext = {}): string {
  const target = branchOr(context.target);
  const owner = context.githubOwner ?? 'its GitHub owner';
  const linked = context.origin === 'linked';
  switch (detail) {
    case 'link_incompatible':
      return incompatibleSentence(context.incompatibleReason ?? null, target);
    case 'branch_protection_unavailable':
      return linked
        ? `GitHub wouldn’t protect ${target}, so agents can’t use it: without protection, ${target} could change without passing checks. Private repositories on GitHub Free can’t have protected branches. Make the repository public or move to a paid plan, then check again.`
        : `GitHub wouldn’t protect ${target} on the new repository, so it wasn’t used: without protection, ${target} could change without passing checks. Use a public repository or a plan that supports protected branches.`;
    case 'target_branch_missing':
      return `${target} no longer exists on GitHub. Create it again under GitHub branches below, then check again, or remove the link.`;
    case 'provider_not_found':
      return `GitHub no longer finds this repository under ${owner}. It was deleted or moved to another owner, or the token can’t reach it.`;
    case 'github_not_connected':
      return `GitHub isn’t connected for ${owner}, so AI Company can’t reach this repository.`;
    case 'github_connection_invalid':
      return context.connectionShort ? `The GitHub connection isn’t working: ${context.connectionShort}.` : 'The GitHub connection isn’t working.';
    case 'github_permission_missing':
      return 'The token lacks a permission this repository needs.';
    default:
      if (detail !== null && Object.hasOwn(REPOSITORY_FAILURES, detail)) return REPOSITORY_FAILURES[detail] as string;
      return linked ? 'The repository didn’t pass its check.' : 'Creating the repository failed.';
  }
}

/** Lower-cases a sentence's first word for use mid-sentence, except proper names ("GitHub") and branch names. */
function lowerFirst(text: string): string {
  return /^(The|There’s|A|An)\b/.test(text) ? text.charAt(0).toLowerCase() + text.slice(1) : text;
}

/** The short form for announcements (§3.6, §6.7): the incompatibility short, or the failure's first clause. */
export function repositoryFailureShort(detail: string | null, context: RepositoryFailureContext = {}): string {
  if (detail === 'link_incompatible') return incompatibleShort(context.incompatibleReason ?? null);
  const sentence = repositoryFailureText(detail, context);
  const clause = sentence.split(/[.:,]/)[0] ?? sentence;
  return lowerFirst(clause);
}

/** Why a target change failed (§6.2.7): the §1.6 sentence of its detail, or the busy wording. */
export function retargetFailureText(detail: string | null, context: RepositoryFailureContext = {}): string {
  if (detail === 'target_branch_busy') return 'an agent pull request opened before the switch, so it was cancelled to keep that pull request’s base';
  if (detail === 'target_branch_protected') return `${branchOr(context.target, 'the branch')} is protected on GitHub by rules AI Company didn’t set`;
  return lowerFirst(repositoryFailureText(detail, context)).replace(/\.$/, '');
}
