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
export const repositoryStatusBadge = (status: string): StatusBadge => lookup(REPOSITORY_STATUS, status) ?? { label: status, variant: 'neutral' };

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

const MERGE_SHORT: Record<MergeState, string> = {
  checks_running: 'Checks running',
  fixing: 'Fixing a failed check',
  waiting_for_dependencies: 'Waiting for dependencies',
  waiting_for_merge: 'Waiting for another merge',
  rebasing: 'Updating with main',
  rerunning_checks: 'Re-running checks',
  merged: 'Merged',
  closed_conflict: 'Closed: conflicted with main',
  closed_cancelled: 'Closed: project cancelled',
  closed_failed: 'Closed: run failed',
  closed: 'Closed',
  scanning: 'Scanning',
  reviewing: 'In review',
  remediating: 'Fixing review findings',
  awaiting_decision: 'Waiting for a decision',
  closed_gate_rejected: 'Closed: quality gate rejected',
};
/** The short merge-state word used in lists, the board and the project page (§1.6). */
export const mergeShort = (state: string): string => lookup(MERGE_SHORT, state) ?? state;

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
 * "(current)", "(after updating with main)", "(after the agent’s fix)", "(after fix round r)", "(after the quality gate
 * was accepted)", combined for the newest group; null for none.
 */
export function checkGroupQualifier(input: { trigger: string; newest: boolean; prStatus: string; round?: number }): string | null {
  const parts: string[] = [];
  if (input.newest && input.prStatus !== 'closed') parts.push('current');
  if (input.trigger === 'rebased') parts.push('after updating with main');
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
 * tasks, the update with main, the merge. Closed pull requests show the steps they reached and "Not merged".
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
    ['Branch is up to date with main', upToDate],
    ['Merged into main', merge],
  ];
  const current = (state: string) => state === 'In progress' || state === 'Waiting' || state.startsWith('Fixing') || state === 'Waiting for a decision';
  return steps.map(([label, state]) => ({ label, state, current: current(state) }));
}

const REPOSITORY_FAILURES: Record<string, string> = {
  provider_refused: 'GitHub refused the worker’s access: the token is missing, expired, or lacks permission for this repository.',
  provider_not_found: 'GitHub couldn’t find the repository or the owner set for the worker.',
  branch_protection_unavailable:
    'GitHub wouldn’t apply branch protection to the new repository, so it wasn’t used: without protection, main could be changed without passing checks.',
  provider_unavailable: 'The Git provider didn’t respond or asked to slow down.',
  repository_not_adopted: 'A repository with this name already exists and wasn’t created by AI Company, so it wasn’t used.',
  provider_mismatch: 'This project’s repository was created with a different Git provider than the worker now uses.',
};

/** Why a repository couldn't be set up (§9.3): the first sentence of the provider failure, or a generic one. */
export function repositoryFailureText(detail: string | null): string {
  return detail !== null && Object.hasOwn(REPOSITORY_FAILURES, detail) ? (REPOSITORY_FAILURES[detail] as string) : 'Creating the repository failed.';
}
