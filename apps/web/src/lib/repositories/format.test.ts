import { INCOMPATIBLE_REASONS } from '@aico/shared';
import { describe, expect, it } from 'vitest';
import { PULL_REQUEST_CHECK_STEPS, GUARDRAIL_LIMITS, type CheckRun, type CheckSummary } from '@aico/shared';
import {
  checkExplanation,
  checkGroupQualifier,
  checkStatusBadge,
  checkSummaryDescription,
  checkSummaryText,
  diffIntro,
  formatBytes,
  formatLimit,
  formatSizeLimit,
  formatStepDuration,
  groupChecksByHead,
  mergePath,
  mergeShort,
  notRunLine,
  providerBadge,
  pullRequestStatusBadge,
  pullRequestStatusWord,
  repositoryFailureText,
  repositoryFailureShort,
  retargetFailureText,
  incompatibleSentence,
  incompatibleShort,
  originWord,
  originSentence,
  latestOf,
  branchOr,
  repositoryStatusBadge,
  runningLine,
  shortSha,
  stepLabel,
} from './format';

const sha = (c: string) => c.repeat(40);
let n = 0;
const check = (overrides: Partial<CheckRun> = {}): CheckRun => ({
  id: `0190a000-0000-7000-8000-${(++n).toString(16).padStart(12, '0')}`,
  step: 'install',
  status: 'passed',
  headSha: sha('a'),
  durationMs: 4200,
  exitCode: 0,
  summary: 'npm ci passed.',
  trigger: 'initial',
  timeoutSeconds: 300,
  stepLimitSeconds: 300,
  logSizeBytes: 2048,
  logTruncated: false,
  createdAt: `2026-10-10T09:00:${String(n).padStart(2, '0')}.000Z`,
  ...overrides,
});

describe('vocabulary (ux §1)', () => {
  it('words repository statuses, providers and PR statuses, with raw values for unknown ones', () => {
    expect(repositoryStatusBadge('provisioning')).toEqual({ label: 'Setting up', variant: 'outline' });
    expect(repositoryStatusBadge('ready')).toEqual({ label: 'Ready', variant: 'success' });
    expect(repositoryStatusBadge('failed')).toEqual({ label: 'Setup failed', variant: 'destructive' });
    expect(repositoryStatusBadge('archived')).toEqual({ label: 'archived', variant: 'neutral' });
    expect(providerBadge('local')).toEqual({ label: 'Local', title: 'Stored by the AI Company worker on its own machine' });
    expect(providerBadge('github')).toEqual({ label: 'GitHub' });
    expect(providerBadge('gitlab')).toEqual({ label: 'gitlab' });
    expect(pullRequestStatusBadge('open')).toEqual({ label: 'Open', variant: 'outline' });
    expect(pullRequestStatusBadge('merged')).toEqual({ label: 'Merged', variant: 'success' });
    expect(pullRequestStatusBadge('closed')).toEqual({ label: 'Closed', variant: 'neutral' });
    expect(pullRequestStatusWord('merged')).toBe('merged');
  });

  it('words check steps and statuses; "error" is “Couldn’t run” with the warning tone', () => {
    expect(stepLabel('install')).toBe('Install');
    expect(stepLabel('test')).toBe('Test');
    expect(checkStatusBadge('passed')).toEqual({ label: 'Passed', variant: 'success' });
    expect(checkStatusBadge('failed')).toEqual({ label: 'Failed', variant: 'destructive' });
    expect(checkStatusBadge('timed_out')).toEqual({ label: 'Timed out', variant: 'destructive' });
    expect(checkStatusBadge('error')).toEqual({ label: 'Couldn’t run', variant: 'warning' });
    expect(checkStatusBadge('mystery')).toEqual({ label: 'mystery', variant: 'neutral' });
  });

  it('explains non-passed steps', () => {
    const limits = { timeoutSeconds: 300, stepLimitSeconds: 300 };
    expect(checkExplanation({ status: 'passed', exitCode: 0, ...limits })).toBeNull();
    expect(checkExplanation({ status: 'failed', exitCode: 1, ...limits })).toBe('Exited with code 1.');
    expect(checkExplanation({ status: 'failed', exitCode: null, ...limits })).toBe('The step failed.');
    expect(checkExplanation({ status: 'timed_out', exitCode: null, ...limits })).toBe('Stopped after 5 min: each step may run for at most 5 min.');
    expect(checkExplanation({ status: 'error', exitCode: null, ...limits })).toBe(
      'The step couldn’t run, for example because the package registry or the container runtime was unavailable. This doesn’t mean the code is wrong; the task is retried.',
    );
  });

  it('explains a timed-out step with the time it got and the configured limit, which can differ (CR-8)', () => {
    // The run's deadline was nearer than the step limit, so the step got 2 min of its 5 min limit.
    expect(checkExplanation({ status: 'timed_out', exitCode: null, timeoutSeconds: 120, stepLimitSeconds: 300 })).toBe(
      'Stopped after 2 min: each step may run for at most 5 min.',
    );
    expect(checkExplanation({ status: 'timed_out', exitCode: null, timeoutSeconds: 120, stepLimitSeconds: null })).toBe('Stopped after 2 min.');
    expect(checkExplanation({ status: 'timed_out', exitCode: null, timeoutSeconds: null, stepLimitSeconds: null })).toBe('Stopped because it ran too long.');
  });

  it('formats limits, durations, sizes and SHAs', () => {
    expect(formatLimit(300)).toBe('5 min');
    expect(formatLimit(3600)).toBe('60 min');
    expect(formatLimit(45)).toBe('45 s');
    expect(formatLimit(90)).toBe('1 min 30 s');
    expect(formatStepDuration(42_000)).toBe('42 s');
    expect(formatStepDuration(125_400)).toBe('2 min 5 s');
    expect(formatStepDuration(300)).toBe('under 1 s');
    expect(formatBytes(12 * 1024)).toBe('12 KB');
    expect(formatBytes(262_144)).toBe('256 KB');
    expect(formatBytes(1500)).toBe('2 KB');
    expect(formatBytes(512)).toBe('512 bytes');
    expect(shortSha(sha('b'))).toBe('bbbbbbb');
  });

  it('words size limits in MB when they are whole mebibytes, otherwise like formatBytes', () => {
    expect(formatSizeLimit(GUARDRAIL_LIMITS.maxFileBytes)).toBe('1 MB');
    expect(formatSizeLimit(GUARDRAIL_LIMITS.maxTotalBytes)).toBe('400 KB');
    expect(formatSizeLimit(2 * 1024 * 1024)).toBe('2 MB');
    expect(formatSizeLimit(1536 * 1024)).toBe('1536 KB');
    expect(formatSizeLimit(512)).toBe('512 bytes');
  });
});

describe('checkSummaryText (ux §1.5, first match wins)', () => {
  const summary = (statuses: (CheckRun['status'] | null)[]): CheckSummary => ({
    state: 'pending',
    steps: (['install', 'build', 'test'] as const).map((step, i) => ({ step, status: statuses[i] ?? null })),
  });
  it('names the first failing step, then a step that couldn’t run, then passed, running, none and incomplete', () => {
    expect(checkSummaryText(summary(['passed', 'failed', null]), false)).toBe('Checks failed: Build');
    expect(checkSummaryText(summary(['passed', 'passed', 'timed_out']), true)).toBe('Checks failed: Test');
    expect(checkSummaryText(summary(['error', null, null]), false)).toBe('Checks couldn’t run: Install');
    expect(checkSummaryText(summary(['passed', 'passed', 'passed']), false)).toBe('Checks passed');
    expect(checkSummaryText(summary(['passed', null, null]), true)).toBe('Checks running (1 of 3 done)');
    expect(checkSummaryText(summary([null, null, null]), true)).toBe('Checks running (0 of 3 done)');
    expect(checkSummaryText(summary([null, null, null]), false)).toBe('No checks yet');
    expect(checkSummaryText(summary(['passed', 'passed', null]), false)).toBe('Checks incomplete (2 of 3)');
  });
  it('says “Not run” for checks a closed pull request never finished, even while the task runs again (QA-3)', () => {
    const notRun = (statuses: (CheckRun['status'] | null)[]): CheckSummary => ({ ...summary(statuses), state: 'not_run' });
    expect(checkSummaryText(notRun(['passed', null, null]), true)).toBe('Not run');
    expect(checkSummaryText(notRun([null, null, null]), false)).toBe('Not run');
    expect(checkSummaryDescription(notRun(['passed', null, null]))).toBe('Checks did not finish before this pull request was merged or closed.');
    // Failures still win, and other states carry no description.
    expect(checkSummaryText({ ...summary(['passed', 'failed', null]), state: 'failed' }, false)).toBe('Checks failed: Build');
    expect(checkSummaryDescription(summary(['passed', null, null]))).toBeNull();
    expect(checkSummaryDescription({ ...summary(['passed', 'passed', 'passed']), state: 'passed' })).toBeNull();
  });
});

describe('mergeShort (ux §1.6)', () => {
  it('has one short word per merge state', () => {
    expect(mergeShort('checks_running', 'main')).toBe('Checks running');
    expect(mergeShort('fixing', 'main')).toBe('Fixing a failed check');
    expect(mergeShort('waiting_for_dependencies', 'main')).toBe('Waiting for dependencies');
    expect(mergeShort('waiting_for_merge', 'main')).toBe('Waiting for another merge');
    expect(mergeShort('rebasing', 'main')).toBe('Updating with main');
    expect(mergeShort('rerunning_checks', 'main')).toBe('Re-running checks');
    expect(mergeShort('merged', 'main')).toBe('Merged');
    expect(mergeShort('closed_conflict', 'main')).toBe('Closed: conflicted with main');
    expect(mergeShort('closed_cancelled', 'main')).toBe('Closed: project cancelled');
    expect(mergeShort('closed_failed', 'main')).toBe('Closed: run failed');
    expect(mergeShort('closed', 'main')).toBe('Closed');
    expect(mergeShort('mystery', 'main')).toBe('mystery');
  });
});

describe('check groups (ux §5.4)', () => {
  it('groups by head SHA, newest group first, steps in Install, Build, Test order', () => {
    const first = [check({ step: 'install' }), check({ step: 'build', status: 'failed', exitCode: 2 })];
    const second = [
      check({ headSha: sha('c'), step: 'build', trigger: 'corrected' }),
      check({ headSha: sha('c'), step: 'install', trigger: 'corrected' }),
      check({ headSha: sha('c'), step: 'test', trigger: 'corrected' }),
    ];
    const groups = groupChecksByHead([...first, ...second]);
    expect(groups.map((g) => g.headSha)).toEqual([sha('c'), sha('a')]);
    expect(groups[0]?.runs.map((r) => r.step)).toEqual(['install', 'build', 'test']);
    expect(groups[0]?.trigger).toBe('corrected');
    expect(groups[1]?.runs.map((r) => r.status)).toEqual(['passed', 'failed']);
    expect(groupChecksByHead([])).toEqual([]);
  });

  it('qualifies the current group and the groups after a fix or an update with main', () => {
    expect(checkGroupQualifier({ trigger: 'initial', newest: true, prStatus: 'open', baseBranch: 'main' })).toBe('(current)');
    expect(checkGroupQualifier({ trigger: 'rebased', newest: true, prStatus: 'merged', baseBranch: 'main' })).toBe('(current, after updating with main)');
    expect(checkGroupQualifier({ trigger: 'corrected', newest: false, prStatus: 'open', baseBranch: 'main' })).toBe('(after the agent’s fix)');
    expect(checkGroupQualifier({ trigger: 'initial', newest: true, prStatus: 'closed', baseBranch: 'main' })).toBeNull();
    expect(checkGroupQualifier({ trigger: 'initial', newest: false, prStatus: 'open', baseBranch: 'main' })).toBeNull();
  });

  it('says which steps didn’t run, and which step is running', () => {
    expect(notRunLine([check({ step: 'install', status: 'failed' })])).toBe('Build and test didn’t run because install failed.');
    expect(notRunLine([check({ step: 'install' }), check({ step: 'build', status: 'timed_out' })])).toBe('Test didn’t run because build timed out.');
    expect(notRunLine([check({ step: 'install', status: 'error' })])).toBe('Build and test didn’t run because install couldn’t run.');
    expect(notRunLine([check({ step: 'install' }), check({ step: 'build' }), check({ step: 'test', status: 'failed' })])).toBeNull();
    expect(notRunLine([check({ step: 'install' })])).toBeNull();
    expect(runningLine([check({ step: 'install' })], true)).toBe('Build is running.');
    expect(runningLine([], true)).toBe('Checks are starting.');
    expect(runningLine([check({ step: 'install' })], false)).toBeNull();
    expect(runningLine([check({ step: 'install', status: 'failed' })], true)).toBeNull();
  });
});

describe('diffIntro (ux §5.5)', () => {
  it('counts files and lines, computed by the app', () => {
    const stat = (path: string, additions: number, deletions: number) => ({ path, change: 'modified' as const, additions, deletions, bytes: 10, binary: false });
    expect(diffIntro([stat('a.ts', 10, 2), stat('b.ts', 5, 0)])).toBe('2 files · 15 lines added · 2 lines removed');
    expect(diffIntro([stat('a.ts', 1, 1)])).toBe('1 file · 1 line added · 1 line removed');
  });
});

describe('mergePath (ux §5.3)', () => {
  const passed = (headSha = sha('a')) => (['install', 'build', 'test'] as const).map((step) => check({ step, headSha }));
  const base = { status: 'open' as const, mergeState: 'checks_running' as const, checkRuns: [] as CheckRun[], dependencies: [] as { status: string }[], baseBranch: 'main' };
  const words = (input: Parameters<typeof mergePath>[0]) => mergePath(input).map((s) => `${s.label} — ${s.state}`);

  it('shows a fresh PR as checks in progress with no dependencies', () => {
    expect(words({ ...base, checkRuns: [check()] })).toEqual([
      'Checks pass on the branch — In progress',
      'Tasks it depends on are merged — Done — no dependencies',
      'Branch is up to date with main — Not started',
      'Merged into main — Not yet',
    ]);
  });

  it('waits for dependencies once checks passed', () => {
    expect(words({ ...base, mergeState: 'waiting_for_dependencies', checkRuns: passed(), dependencies: [{ status: 'running' }] })).toEqual([
      'Checks pass on the branch — Done',
      'Tasks it depends on are merged — Waiting',
      'Branch is up to date with main — Not started',
      'Merged into main — Not yet',
    ]);
  });

  it('is updating with main while rebasing, and done when merged', () => {
    expect(mergePath({ ...base, mergeState: 'rebasing', checkRuns: passed(), dependencies: [{ status: 'succeeded' }] })[2]?.state).toBe('In progress');
    expect(words({ ...base, status: 'merged', mergeState: 'merged', checkRuns: passed(), dependencies: [{ status: 'succeeded' }] })).toEqual([
      'Checks pass on the branch — Done',
      'Tasks it depends on are merged — Done',
      'Branch is up to date with main — Done',
      'Merged into main — Done',
    ]);
  });

  it('shows the steps a closed PR reached, failed checks, and “Not merged”', () => {
    expect(
      words({ ...base, status: 'closed', mergeState: 'closed_failed', checkRuns: [check({ step: 'install' }), check({ step: 'build', status: 'failed' })], dependencies: [{ status: 'pending' }] }),
    ).toEqual([
      'Checks pass on the branch — Failed',
      'Tasks it depends on are merged — Not started',
      'Branch is up to date with main — Not started',
      'Merged into main — Not merged',
    ]);
    expect(mergePath({ ...base, status: 'open', mergeState: 'fixing', checkRuns: [check({ status: 'failed' })] })[0]?.state).toBe('In progress');
    expect(mergePath({ ...base, status: 'closed', mergeState: 'closed_conflict', checkRuns: passed() })[0]?.state).toBe('Done');
  });

  it('marks the step in progress as current', () => {
    expect(mergePath({ ...base, checkRuns: [check()] }).map((s) => s.current)).toEqual([true, false, false, false]);
  });
});

describe('Phase 5 vocabulary (ux §1.1, §1.3, §1.9, §3.5)', () => {
  it('words the new steps, skipped checks and merge states', () => {
    expect(stepLabel('lint')).toBe('Lint');
    expect(stepLabel('audit')).toBe('Dependency audit');
    expect(stepLabel('secrets')).toBe('Secret scan');
    expect(checkStatusBadge('skipped')).toEqual({ label: 'Skipped', variant: 'neutral' });
    expect(mergeShort('scanning', 'main')).toBe('Scanning');
    expect(mergeShort('reviewing', 'main')).toBe('In review');
    expect(mergeShort('remediating', 'main')).toBe('Fixing review findings');
    expect(mergeShort('awaiting_decision', 'main')).toBe('Waiting for a decision');
    expect(mergeShort('closed_gate_rejected', 'main')).toBe('Closed: quality gate rejected');
  });

  it('qualifies check groups after a fix round and after an accepted gate', () => {
    expect(checkGroupQualifier({ trigger: 'remediation', newest: false, prStatus: 'open', round: 2, baseBranch: 'main' })).toBe('(after fix round 2)');
    expect(checkGroupQualifier({ trigger: 'resumed', newest: true, prStatus: 'merged', baseBranch: 'main' })).toBe('(current, after the quality gate was accepted)');
  });

  it('counts a six-step summary and treats skipped as passed', () => {
    const six = (statuses: (CheckRun['status'] | null)[]): CheckSummary => ({
      state: 'pending',
      steps: (['install', 'build', 'lint', 'test', 'audit', 'secrets'] as const).map((step, i) => ({ step, status: statuses[i] ?? null })),
    });
    expect(checkSummaryText(six(['passed', 'passed', 'skipped', 'passed', 'passed', 'passed']), false)).toBe('Checks passed');
    expect(checkSummaryText(six(['passed', 'passed', null, null, null, null]), true)).toBe('Checks running (2 of 6 done)');
  });

  it('lists the steps after a stopped one over the Phase 5 step list', () => {
    expect(notRunLine([check({ step: 'install' }), check({ step: 'build', status: 'failed' })], PULL_REQUEST_CHECK_STEPS)).toBe(
      'Lint, test, dependency audit and secret scan didn’t run because build failed.',
    );
  });

  it('shows the quality-gate step for Phase 5 pull requests (§1.10)', () => {
    const base = { status: 'open' as const, checkRuns: [] as CheckRun[], dependencies: [] as { status: string }[], prePhase5: false, mergeReady: false, acceptedGate: null, remediationRounds: 0, maxRounds: 2, baseBranch: 'main' };
    expect(mergePath({ ...base, mergeState: 'reviewing' })[0]).toEqual({ label: 'Quality gate passes', state: 'In progress', current: true });
    expect(mergePath({ ...base, mergeState: 'remediating', remediationRounds: 1 })[0]?.state).toBe('Fixing (round 1 of 2)');
    expect(mergePath({ ...base, mergeState: 'awaiting_decision' })[0]?.state).toBe('Waiting for a decision');
    expect(mergePath({ ...base, status: 'closed', mergeState: 'closed_gate_rejected' })[0]?.state).toBe('Rejected');
    expect(mergePath({ ...base, mergeState: 'waiting_for_dependencies', mergeReady: true, dependencies: [{ status: 'running' }] }).map((s) => s.state)).toEqual([
      'Done',
      'Waiting',
      'Not started',
      'Not yet',
    ]);
    expect(mergePath({ ...base, status: 'merged', mergeState: 'merged', acceptedGate: { defectCount: 2 } })[0]?.state).toBe('Done — accepted by an owner or admin');
  });
});

describe('repositoryFailureText (ux §9.3)', () => {
  it('uses the first sentence of the provider failure, or a generic one', () => {
    expect(repositoryFailureText('provider_not_found', { githubOwner: 'acme' })).toBe(
      'GitHub no longer finds this repository under acme. It was deleted or moved to another owner, or the token can’t reach it.',
    );
    expect(repositoryFailureText('provider_unavailable')).toBe('GitHub didn’t respond or asked to slow down.');
    expect(repositoryFailureText('repository_not_adopted')).toBe('A repository with this name already exists and wasn’t created by AI Company, so it wasn’t used.');
    expect(repositoryFailureText('provider_mismatch')).toBe('This project’s repository was created with a different Git provider than the worker now uses.');
    expect(repositoryFailureText('checks_failed')).toBe('Creating the repository failed.');
    expect(repositoryFailureText(null)).toBe('Creating the repository failed.');
  });

  it('words linked repository failures with the target branch and GitHub owner (GitHub ux §1.5–1.6)', () => {
    const linked = { origin: 'linked', target: 'aico/shop', githubOwner: 'acme' };
    expect(repositoryFailureText('link_incompatible', { ...linked, incompatibleReason: 'no_lockfile' })).toBe(
      'There’s no package-lock.json at the root of aico/shop. Run npm install, commit the lockfile, then check again.',
    );
    expect(repositoryFailureText('link_incompatible', { ...linked, incompatibleReason: null })).toBe('The repository didn’t pass the compatibility check.');
    expect(repositoryFailureText('branch_protection_unavailable', linked)).toContain('GitHub wouldn’t protect aico/shop, so agents can’t use it');
    expect(repositoryFailureText('branch_protection_unavailable', { target: 'main' })).toContain('GitHub wouldn’t protect main on the new repository');
    expect(repositoryFailureText('target_branch_missing', linked)).toBe(
      'aico/shop no longer exists on GitHub. Create it again under GitHub branches below, then check again, or remove the link.',
    );
    expect(repositoryFailureText('github_not_connected', linked)).toBe('GitHub isn’t connected for acme, so AI Company can’t reach this repository.');
    expect(repositoryFailureText('github_connection_invalid', { ...linked, connectionShort: 'GitHub rejected the token' })).toBe(
      'The GitHub connection isn’t working: GitHub rejected the token.',
    );
    expect(repositoryFailureText(null, linked)).toBe('The repository didn’t pass its check.');
    for (const reason of INCOMPATIBLE_REASONS) expect(incompatibleSentence(reason, 'x')).not.toBe('The repository didn’t pass the compatibility check.');
    expect(incompatibleShort('not_npm')).toBe('uses pnpm or Yarn');
    expect(repositoryFailureShort('link_incompatible', { incompatibleReason: 'missing_script_test' })).toBe('no test script');
    expect(repositoryFailureShort('target_branch_missing', linked)).toBe('aico/shop no longer exists on GitHub');
    expect(retargetFailureText('target_branch_busy')).toBe(
      'an agent pull request opened before the switch, so it was cancelled to keep that pull request’s base',
    );
    expect(retargetFailureText('provider_unavailable')).toBe('GitHub didn’t respond or asked to slow down');
    expect(retargetFailureText('target_branch_missing', { target: 'aico/y' })).toBe('aico/y no longer exists on GitHub. Create it again under GitHub branches below, then check again, or remove the link');
  });

  it('names the status by origin and pending target (GitHub ux §1.3–1.4)', () => {
    expect(repositoryStatusBadge('provisioning', 'linked', null)).toEqual({ label: 'Checking', variant: 'outline' });
    expect(repositoryStatusBadge('provisioning', 'linked', 'aico/x')).toEqual({ label: 'Switching branch', variant: 'outline' });
    expect(repositoryStatusBadge('failed', 'linked')).toEqual({ label: 'Check failed', variant: 'destructive' });
    expect(repositoryStatusBadge('failed', 'created')).toEqual({ label: 'Setup failed', variant: 'destructive' });
    expect(originWord('linked')).toBe('Linked');
    expect(originWord('created')).toBe('Created');
    expect(originWord('mirrored')).toBe('mirrored');
    expect(originSentence('created', 4)).toBe('Created by AI Company from the project template (version 4).');
    expect(originSentence('linked', null)).toBe('An existing GitHub repository an owner or admin linked to this project.');
  });

  it('names the base branch in merge copy, or the target branch when unknown (GitHub ux §13)', () => {
    expect(mergeShort('rebasing', 'aico/x')).toBe('Updating with aico/x');
    expect(mergePath({ status: 'open', mergeState: 'checks_running', checkRuns: [], dependencies: [], baseBranch: 'aico/x' }).map((s) => s.label)).toContain('Merged into aico/x');
    expect(latestOf('aico/x')).toBe('the latest aico/x');
    expect(latestOf(null)).toBe('the latest commit of the target branch');
    expect(branchOr(undefined)).toBe('the target branch');
  });
});
