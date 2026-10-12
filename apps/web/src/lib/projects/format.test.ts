import { describe, expect, it } from 'vitest';
import { GUARDRAIL_LIMITS, RUN_FAILURE_DETAILS } from '@aico/shared';
import {
  failureExplanation,
  failureLink,
  needsInputExplanation,
  formatDuration,
  formatTokens,
  formatUsd,
  outcomeNote,
  projectStatusBadge,
  runStatusBadge,
  sumUsd,
  taskStatusBadge,
} from './format';

describe('cost and token formats', () => {
  it('prefixes the API decimal string verbatim', () => {
    expect(formatUsd('0.000312')).toBe('$0.000312');
    expect(formatUsd('0.000000')).toBe('$0.000000');
    expect(formatUsd('12345.678901')).toBe('$12345.678901');
  });

  it('sums six-decimal strings exactly, without floating point', () => {
    expect(sumUsd([])).toBe('0.000000');
    expect(sumUsd(['0.000001', '0.000002'])).toBe('0.000003');
    expect(sumUsd(['0.100000', '0.200000'])).toBe('0.300000');
    expect(sumUsd(['9999999.999999', '0.000001'])).toBe('10000000.000000');
  });

  it('groups tokens en-US', () => {
    expect(formatTokens(12345)).toBe('12,345');
    expect(formatTokens(0)).toBe('0');
  });
});

describe('formatDuration', () => {
  const start = '2026-10-10T09:00:00.000Z';
  it('formats seconds and minutes', () => {
    expect(formatDuration({ status: 'succeeded', startedAt: start, finishedAt: '2026-10-10T09:00:42.400Z' })).toBe('42 s');
    expect(formatDuration({ status: 'failed', startedAt: start, finishedAt: '2026-10-10T09:02:05.000Z' })).toBe('2 min 5 s');
  });
  it('says Running for a running run and null when not recorded', () => {
    expect(formatDuration({ status: 'running', startedAt: start, finishedAt: null })).toBe('Running');
    expect(formatDuration({ status: 'failed', startedAt: null, finishedAt: null })).toBeNull();
  });
});

describe('status badges', () => {
  it('maps project statuses', () => {
    expect(projectStatusBadge('active')).toEqual({ label: 'In progress', variant: 'outline' });
    expect(projectStatusBadge('completed')).toEqual({ label: 'Completed', variant: 'success' });
    expect(projectStatusBadge('failed')).toEqual({ label: 'Failed', variant: 'destructive' });
    expect(projectStatusBadge('paused')).toEqual({ label: 'Paused', variant: 'warning' });
    expect(projectStatusBadge('cancelling')).toEqual({ label: 'Cancelling', variant: 'warning' });
    expect(projectStatusBadge('cancelled')).toEqual({ label: 'Cancelled', variant: 'neutral' });
  });
  it('maps task statuses', () => {
    expect(taskStatusBadge('pending')).toEqual({ label: 'Waiting', variant: 'neutral' });
    expect(taskStatusBadge('queued')).toEqual({ label: 'Queued', variant: 'neutral' });
    expect(taskStatusBadge('running')).toEqual({ label: 'Running', variant: 'outline' });
    expect(taskStatusBadge('succeeded')).toEqual({ label: 'Succeeded', variant: 'success' });
    expect(taskStatusBadge('failed')).toEqual({ label: 'Failed', variant: 'destructive' });
    expect(taskStatusBadge('blocked')).toEqual({ label: 'Blocked', variant: 'warning' });
    expect(taskStatusBadge('cancelled')).toEqual({ label: 'Cancelled', variant: 'neutral' });
    expect(taskStatusBadge('awaiting_approval')).toEqual({ label: 'Awaiting approval', variant: 'warning' });
  });
  it('maps run statuses', () => {
    expect(runStatusBadge('timed_out')).toEqual({ label: 'Timed out', variant: 'destructive' });
    expect(runStatusBadge('budget_exceeded')).toEqual({ label: 'Run limit reached', variant: 'warning' });
  });
  it('shows unknown values as neutral raw text', () => {
    expect(taskStatusBadge('paused')).toEqual({ label: 'paused', variant: 'neutral' });
    expect(projectStatusBadge('archived')).toEqual({ label: 'archived', variant: 'neutral' });
    expect(runStatusBadge('weird')).toEqual({ label: 'weird', variant: 'neutral' });
  });
});

describe('failureExplanation', () => {
  it('explains each category and appends the user-safe details', () => {
    expect(failureExplanation({ status: 'failed', failureCategory: 'model_error', failureMessage: 'CLI exited 1' })).toBe(
      'Why it failed: The model call failed. Details: CLI exited 1',
    );
    expect(failureExplanation({ status: 'timed_out', failureCategory: 'timeout', failureMessage: null })).toBe(
      'Why it failed: The run took too long and was stopped.',
    );
    expect(failureExplanation({ status: 'failed', failureCategory: 'validation_error', failureMessage: null })).toBe(
      'Why it failed: The agent’s answer didn’t match the required format, even after one correction request.',
    );
    expect(failureExplanation({ status: 'failed', failureCategory: 'policy_violation', failureMessage: null })).toBe(
      'Why it failed: The run was refused: the assigned agent wasn’t allowed to run.',
    );
    expect(failureExplanation({ status: 'failed', failureCategory: null, failureMessage: null })).toBe('Why it failed: The run failed.');
  });
  it('gives the missing-CLI message as the whole explanation (Phase 7 ux §1.5)', () => {
    expect(failureExplanation({ status: 'failed', failureCategory: 'model_error', failureMessage: 'The Codex CLI was not found on the worker host.' })).toBe(
      'Why it failed: The Codex CLI was not found on the worker host.',
    );
  });
  it('explains a deferred run as waiting, never as a failure (Phase 7 ux §7.3)', () => {
    const now = new Date('2026-10-11T13:00:00.000Z');
    const deferred = (deferral: { provider: 'anthropic' | 'openai'; window: 'five_hour' | 'seven_day' | null; resetsAt: string | null } | null) =>
      failureExplanation({ status: 'deferred', failureCategory: 'provider_rate_limited', failureMessage: null, deferral }, { now });
    expect(deferred({ provider: 'anthropic', window: 'five_hour', resetsAt: '2026-10-11T14:00:00.000Z' })).toBe(
      'Why it stopped: Claude’s 5-hour window reached its limit. Nothing failed and the attempt isn’t counted. The task runs again after the reset at 14:00 UTC.',
    );
    expect(deferred({ provider: 'openai', window: 'seven_day', resetsAt: '2026-10-12T08:00:00.000Z' })).toContain('Codex’s weekly window reached its limit.');
    expect(deferred({ provider: 'openai', window: 'seven_day', resetsAt: '2026-10-12T08:00:00.000Z' })).toContain('at Mon 08:00 UTC.');
    const fallback = 'Why it stopped: an AI subscription’s usage limit was reached. Nothing failed and the attempt isn’t counted. The task runs again after the reset.';
    expect(deferred(null)).toBe(fallback);
    expect(deferred({ provider: 'anthropic', window: null, resetsAt: null })).toBe(fallback);
    expect(
      failureExplanation({ status: 'deferred', failureCategory: 'provider_rate_limited', failureMessage: null, deferral: null }, { pullRequestClosed: true }),
    ).toBe(`${fallback} Its pull request was closed; the next run starts again from the latest commit of the target branch.`);
    // ADR 0020: with the project's repository known, the sentence names its target branch.
    expect(
      failureExplanation(
        { status: 'deferred', failureCategory: 'provider_rate_limited', failureMessage: null, deferral: null },
        { pullRequestClosed: true, repository: { id: 'r', targetBranch: 'aico/shop', githubOwner: 'acme' } },
      ),
    ).toBe(`${fallback} Its pull request was closed; the next run starts again from the latest aico/shop.`);
    expect(runStatusBadge('deferred')).toEqual({ label: 'Waiting for usage window', variant: 'neutral' });
  });
  it('uses the run-limit sentence for run-limit stops (Phase 7 ux §1.7) and nothing for successful ones', () => {
    expect(failureExplanation({ status: 'budget_exceeded', failureCategory: null, failureMessage: null })).toBe(
      'Stopped by a run limit: the agent’s tokens per run, or a daily cost limit before those were removed. The output was not used.',
    );
    expect(failureExplanation({ status: 'succeeded', failureCategory: null, failureMessage: null })).toBeNull();
  });
  it('explains a run stopped by an owner cancel, with the unknown cost only when a call was stopped mid-way', () => {
    const stopped = 'Why it stopped: the project was cancelled, so the run was stopped and its output wasn’t used.';
    expect(failureExplanation({ status: 'cancelled', failureCategory: 'cancelled_by_owner', failureMessage: null, costUnknown: true })).toBe(
      `${stopped} The cost shown covers completed model calls only. One call was stopped mid-way; its cost isn’t known and isn’t included.`,
    );
    expect(failureExplanation({ status: 'cancelled', failureCategory: 'cancelled_by_owner', failureMessage: null, costUnknown: false })).toBe(stopped);
    expect(failureExplanation({ status: 'cancelled', failureCategory: null, failureMessage: null })).toBeNull();
  });
  it('tells an input integrity failure from a failed save, and words an unknown storage failure generically', () => {
    const run = (storageFailure: 'input_integrity' | 'write_failed' | null, failureMessage: string | null = null) =>
      failureExplanation({ status: 'failed', failureCategory: 'storage_error', failureMessage, storageFailure });
    expect(run('input_integrity')).toBe(
      'Why it failed: A document this task needed failed its integrity check or is missing, so the run stopped before any model call. No usage was recorded.',
    );
    expect(run('write_failed', 'Store unavailable.')).toBe(
      'Why it failed: The agent’s document couldn’t be saved, so its output wasn’t used. The model calls it made still count toward your subscription and are included in the usage. Retrying runs the task again. Details: Store unavailable.',
    );
    expect(run(null)).toBe(
      'Why it failed: A stored document couldn’t be read or saved, so the run stopped and its output wasn’t used. Any model calls it made are included in the usage.',
    );
  });
});

describe('failureExplanation: engineering runs (Phase 4 ux §9)', () => {
  const run = (failureDetail: string | null, extra: Record<string, unknown> = {}) => ({
    status: 'failed',
    failureCategory: 'tool_error',
    failureMessage: null as string | null,
    failureDetail,
    guardrailReasons: [] as { code: string; path?: string }[],
    runTimeoutSeconds: 3600,
    failedStep: null as string | null,
    ...extra,
  });
  const repository = { id: '01900000-0000-7000-8000-0000000000aa', targetBranch: 'main', githubOwner: null };
  const queued = { latest: true, taskStatus: 'queued', attempts: 1, maxAttempts: 3, manage: true, role: 'BACKEND' as const, repository };
  const failed = { ...queued, taskStatus: 'failed', attempts: 3 };
  it('explains a guardrail rejection with its reasons', () => {
    expect(
      failureExplanation(run('guardrail_rejected', { failureCategory: 'validation_error', guardrailReasons: [{ code: 'protected_path', path: '.github/ci.yml' }, { code: 'too_many_files' }], failureMessage: 'The change broke the change rules.' }), queued),
    ).toBe(
      'Why it failed: The agent’s change was rejected before it was committed, even after one correction: it changed a protected file (.github/ci.yml). Agents can’t change CI, dependency or agent-configuration files; it changed more than 60 files. Nothing was pushed, so main is unchanged. Retrying runs the task again from the latest main. Details: The change broke the change rules.',
    );
  });
  it('names the failed step and what happens next, for owners and viewers', () => {
    const message = "Build failed (exit code 2) on the agent's change, also after the correction.";
    expect(failureExplanation(run('checks_failed', { failureMessage: message, failedStep: 'build' }), queued)).toBe(
      `Why it failed: Build failed on the agent’s change, and failed again after one correction. Nothing was merged. The task runs again automatically (attempt 2 of 3). Details: ${message}`,
    );
    // The step comes from the contract's `failedStep`, never from the message text.
    expect(failureExplanation(run('checks_failed', { failureMessage: 'Build failed on the agent.', failedStep: 'test' }), failed)).toBe(
      'Why it failed: Test failed on the agent’s change, and failed again after one correction. Nothing was merged. No attempts are left. An owner or admin can retry the task. Details: Build failed on the agent.',
    );
    expect(failureExplanation(run('checks_failed', { failureMessage: null, failedStep: null }), { ...failed, manage: false })).toBe(
      'Why it failed: A check failed on the agent’s change, and failed again after one correction. Nothing was merged. No attempts are left.',
    );
    expect(failureExplanation(run('check_infrastructure', { failureMessage: 'Install could not run in the sandbox.', failedStep: 'install' }))).toBe(
      'Why it failed: Install couldn’t run (the package registry or container runtime was unavailable). Nothing was merged. Details: Install could not run in the sandbox.',
    );
  });
  it('uses the conflict form of the retry tail', () => {
    expect(failureExplanation(run('merge_conflict'), queued)).toBe(
      'Why it failed: The change conflicted with work merged into main while this task ran, so its pull request was closed. It runs again from the latest main as a new attempt.',
    );
    expect(failureExplanation(run('merge_conflict'), failed)).toBe(
      'Why it failed: The change conflicted with work merged into main while this task ran, so its pull request was closed. No attempts are left, so the task failed.',
    );
  });
  it('words provider and sandbox failures, the not-retryable ones without a tail', () => {
    expect(failureExplanation(run('provider_unavailable'), queued)).toContain('The Git provider didn’t respond or asked to slow down. Nothing was merged. The task runs again');
    expect(failureExplanation(run('provider_refused'), queued)).toBe(
      'Why it failed: GitHub refused access to this repository: the token may not include it, or it lacks a permission. Nothing was pushed. Check the connection in Settings → Integrations, then retry the task.',
    );
    expect(failureExplanation(run('repository_not_adopted'), queued)).toBe(
      'Why it failed: A repository with this name already exists and wasn’t created by AI Company, so it wasn’t used. Rename or remove it, then retry.',
    );
    expect(failureExplanation(run('provider_not_found'))).toContain('GitHub couldn’t find this repository under its GitHub owner: it may have been deleted or moved, or the token can’t reach it.');
    expect(failureExplanation(run('branch_protection_unavailable'))).toContain('GitHub wouldn’t protect the target branch on the new repository');
    expect(failureExplanation(run('sandbox_unavailable'), { ...queued, latest: false })).toBe(
      'Why it failed: The isolated container for checks couldn’t start on the worker. Nothing was merged.',
    );
  });
  it('explains a provider mismatch without a retry tail, because retrying fails the same way (CR-3)', () => {
    const text =
      'Why it failed: This project’s repository was created with a different Git provider than the worker now uses. Switch the worker back to that provider, or ask an admin to move the repository.';
    expect(failureExplanation(run('provider_mismatch'), queued)).toBe(text);
    expect(failureExplanation(run('provider_mismatch'), failed)).toBe(text);
  });
  it('words the Phase 5 failures (§13.2)', () => {
    expect(failureExplanation(run('review_unavailable', { status: 'failed' }), { ...queued, taskStatus: 'blocked', blockedReason: 'agent_unavailable' })).toBe(
      'Why it failed: No enabled Security or QA agent could review the change (missing, disabled, suspended or archived), so the run stopped. Nothing was merged. Register or enable one, then retry the task.',
    );
    expect(failureExplanation(run('review_unavailable'), { ...queued, taskStatus: 'blocked', blockedReason: 'agent_unavailable', manage: false })).toBe(
      'Why it failed: No enabled Security or QA agent could review the change (missing, disabled, suspended or archived), so the run stopped. Nothing was merged.',
    );
    expect(failureExplanation(run('review_unavailable'), { ...queued, taskStatus: 'blocked', blockedReason: 'org_budget_exceeded' })).toBe(
      'Why it failed: The organization had reached its daily cost limit before a review could start, which no longer applies. Nothing was merged. Retry the task to run it.',
    );
    expect(failureExplanation(run('review_unavailable'), queued)).toBe(
      'Why it failed: A review agent didn’t respond or its model call failed. Nothing was merged. The task runs again automatically (attempt 2 of 3).',
    );
    expect(failureExplanation(run('review_invalid'))).toBe(
      'Why it failed: A review agent’s output was invalid even after one correction, so the review couldn’t be used and the pull request was closed. Nothing was merged. Retrying runs the task again from the latest commit of the target branch.',
    );
    expect(failureExplanation(run('gate_rejected'))).toBe(
      'Why it failed: An owner or admin rejected the quality gate. The pull request was closed and its open defects were marked obsolete. Retrying runs the task again from the latest commit of the target branch.',
    );
    expect(failureExplanation(run('check_infrastructure', { failedStep: 'audit' }))).toBe(
      'Why it failed: The dependency audit couldn’t reach the package registry and no recent saved result exists. Nothing was merged.',
    );
  });
  it('words the secret and role-scope guardrails without a value (§13.2)', () => {
    const reasons = [{ code: 'secret_detected', path: 'src/config.ts', line: 12, ruleId: 'github_token' }, { code: 'secret_detected', path: 'agent:summary', ruleId: 'jwt' }, { code: 'outside_role_scope', path: 'src/app.ts' }];
    expect(failureExplanation(run('guardrail_rejected', { failureCategory: 'validation_error', guardrailReasons: reasons }))).toContain(
      'it contains what looks like a secret (GitHub token) in src/config.ts, line 12. The value isn’t stored or shown; it contains what looks like a secret (JSON Web Token) in the agent’s summary. The value isn’t stored or shown; a QA agent may change only test files and documentation, but it changed src/app.ts. Nothing was pushed',
    );
  });
  it('words review-run outcomes: a sibling stop, too large to review, and the coding run after it', () => {
    expect(failureExplanation({ status: 'cancelled', failureCategory: null, failureMessage: 'Stopped because the other review of this round failed.' })).toBe(
      'Why it stopped: Stopped because the other review of this round failed.',
    );
    expect(failureExplanation({ status: 'failed', failureCategory: 'validation_error', failureMessage: null }, { purpose: 'security_review' })).toBe(
      'Why it failed: The review couldn’t be used: the change was too large to review, or the agent’s output didn’t match the required format even after one correction.',
    );
    expect(failureExplanation(run('review_unavailable', { failureCategory: 'validation_error' }), failed)).toBe(
      'Why it failed: The change couldn’t be reviewed: it was too large to review, or a review’s output was invalid. Nothing was merged. Retrying runs the task again from the latest main.',
    );
  });
  it('words a binary file and a secret in a file name (path only)', () => {
    expect(failureExplanation(run('guardrail_rejected', { failureCategory: 'validation_error', guardrailReasons: [{ code: 'binary_file', path: 'a.bin' }, { code: 'secret_detected', path: 'api/src/[redacted]****.ts', ruleId: 'github_token' }] }))).toContain(
      'it added a binary file (a.bin); only png, jpg, jpeg, gif, webp or ico images may be binary; it contains what looks like a secret (GitHub token) in api/src/[redacted]****.ts. The value isn’t stored or shown',
    );
  });
  it('explains a run waiting for a decision (§1.13)', () => {
    expect(runStatusBadge('needs_input')).toEqual({ label: 'Waiting for decision', variant: 'warning' });
    expect(needsInputExplanation()).toBe('The run stopped with blocking defects for an owner or admin to decide. It made no further model calls.');
    expect(needsInputExplanation(3)).toBe('The run stopped with 3 blocking defects for an owner or admin to decide. It made no further model calls.');
  });
  it('words the GitHub connection failures with the next step for owners and admins only (GitHub ux §1.7)', () => {
    const linked = { ...queued, repository: { id: repository.id, targetBranch: 'aico/todo', githubOwner: 'acme' } };
    const viewer = { ...linked, manage: false };
    expect(failureExplanation(run('github_not_connected'), linked)).toBe(
      'Why it failed: GitHub isn’t connected for acme, so the agent couldn’t reach the repository. Nothing was pushed. Connect GitHub in Settings → Integrations, then retry the task.',
    );
    expect(failureExplanation(run('github_not_connected'), viewer)).toBe('Why it failed: GitHub isn’t connected for acme, so the agent couldn’t reach the repository. Nothing was pushed.');
    expect(failureExplanation(run('github_not_connected'))).toContain('GitHub isn’t connected for this repository’s GitHub owner');
    expect(failureExplanation(run('github_connection_invalid'), linked)).toContain('Fix the connection in Settings → Integrations, then retry the task.');
    expect(failureExplanation(run('github_permission_missing', { failurePermission: 'statuses' }), linked)).toBe(
      'Why it failed: GitHub refused because the token lacks the Commit statuses permission. Nothing was pushed. Add it to the token on GitHub, choose Verify again in Settings → Integrations, then retry the task.',
    );
    expect(failureExplanation(run('github_permission_missing'), viewer)).toBe('Why it failed: GitHub refused because the token lacks a required permission. Nothing was pushed.');
    expect(failureExplanation(run('target_branch_missing'), linked)).toBe(
      'Why it failed: The target branch aico/todo no longer exists on GitHub, so the agent had nothing to start from. Nothing was pushed. On the repository page, set another branch as the agent base or create aico/todo again, then retry the task.',
    );
    expect(failureExplanation(run('provider_refused', { failureReason: 'branch_exists' }), linked)).toContain('Nothing was overwritten. Rename or delete that branch on GitHub, then retry the task.');
    expect(failureExplanation(run('link_incompatible'), viewer)).toBe('Why it failed: The linked repository didn’t pass its check, so no agent can work in it. Nothing was pushed.');
    expect(failureExplanation(run('merge_conflict'), linked)).toContain('merged into aico/todo while this task ran');
    // Runs record the specific cause (18a7e9f): the connection's status detail and the failed compatibility rule.
    expect(failureExplanation(run('github_connection_invalid', { connectionStatusDetail: 'token_rejected' }), viewer)).toBe(
      'Why it failed: The GitHub connection stopped working (GitHub rejected the token), so the run stopped. Nothing was pushed.',
    );
    expect(failureExplanation(run('github_connection_invalid', { connectionStatusDetail: 'permission_missing:contents' }), linked)).toContain(
      'The GitHub connection stopped working (the token lacks the Contents permission), so the run stopped.',
    );
    expect(failureExplanation(run('link_incompatible', { incompatibleReason: 'no_lockfile' }), viewer)).toBe(
      'Why it failed: The linked repository didn’t pass its check (no package-lock.json), so no agent can work in it. Nothing was pushed.',
    );
  });

  it('links the next step of a GitHub failure for owners and admins (GitHub ux §1.7)', () => {
    const linked = { ...queued, repository: { id: repository.id, targetBranch: 'aico/todo', githubOwner: 'acme' } };
    expect(failureLink(run('github_not_connected'), linked)).toEqual({ href: '/settings/integrations', label: 'Settings → Integrations' });
    expect(failureLink(run('target_branch_missing'), linked)).toEqual({ href: `/repositories/${repository.id}#github-branches-heading`, label: 'Open the repository page' });
    expect(failureLink(run('provider_refused', { failureReason: 'branch_exists' }), linked)).toBeNull();
    expect(failureLink(run('github_not_connected'), { ...linked, manage: false })).toBeNull();
    expect(failureLink(run('checks_failed'), linked)).toBeNull();
  });

  it('has its own text for every failure detail in the contract', () => {
    const fallback = failureExplanation(run(null));
    for (const detail of RUN_FAILURE_DETAILS) {
      const text = failureExplanation(run(detail, { failureCategory: 'validation_error' }));
      expect(text, detail).not.toBe(fallback);
      expect(text, detail).not.toBe(failureExplanation(run(null, { failureCategory: 'validation_error' })));
    }
  });
  it('words the Codex refusal for coding and review runs, saying retrying won’t help (Phase 7 ux §1.5)', () => {
    const refused = run('provider_unsupported_for_purpose', { status: 'failed', failureCategory: 'policy_violation' });
    expect(failureExplanation(refused, { role: 'BACKEND', agentName: 'Bo', manage: true })).toBe(
      'Why it failed: Codex agents can’t read or change code yet on this computer, so no model call was made and retrying won’t help. Move Bo to a Claude model with a new version, then retry the task.',
    );
    expect(failureExplanation(refused, { role: 'QA', agentName: 'Quinn', purpose: 'qa_review' })).toBe(
      'Why it failed: Codex agents can’t review code yet on this computer, so no model call was made and retrying won’t help. Move Quinn to a Claude model with a new version, then retry the task.',
    );
    expect(failureExplanation(refused, { purpose: 'release_qa_verification', agentName: 'Quinn' })).toContain('can’t review code yet');
  });
  it('words the guardrail limits from the shared contract', () => {
    const reasons = [{ code: 'file_too_large', path: 'big.bin' }, { code: 'too_many_files' }, { code: 'diff_too_large' }];
    expect(failureExplanation(run('guardrail_rejected', { failureCategory: 'validation_error', guardrailReasons: reasons }))).toContain(
      `a file is over 1 MB (big.bin); it changed more than ${GUARDRAIL_LIMITS.maxFiles} files; it changed more than 400 KB in total.`,
    );
  });
  it('falls back to the category text for engineering runs without a detail', () => {
    expect(failureExplanation(run(null))).toBe(
      'Why it failed: A step outside the model failed: preparing the workspace, running checks, or talking to the Git provider.',
    );
    expect(failureExplanation(run(null, { failureCategory: 'validation_error' }), queued)).toBe(
      'Why it failed: The agent’s change didn’t pass the change rules or the required format, even after one correction.',
    );
    expect(failureExplanation(run(null, { status: 'timed_out', failureCategory: 'timeout' }), queued)).toBe(
      'Why it failed: The coding run took longer than its time limit (60 min) and was stopped. Its container was stopped and its workspace removed.',
    );
    expect(failureExplanation(run(null, { status: 'timed_out', failureCategory: 'timeout', runTimeoutSeconds: null }), queued)).toBe(
      'Why it failed: The coding run took longer than its time limit and was stopped. Its container was stopped and its workspace removed.',
    );
    // A planning run keeps the Phase 2A wording.
    expect(failureExplanation(run(null, { status: 'timed_out', failureCategory: 'timeout' }), { role: 'PRODUCT_MANAGER' })).toBe(
      'Why it failed: The run took too long and was stopped.',
    );
  });
});

describe('outcomeNote', () => {
  const t = (status: string, blockedReason: string | null = null, artifacts: unknown[] = []) => ({ status, blockedReason, parentTaskId: 'root', artifacts });
  const doc = [{ id: 'a' }];
  it('is null while the project is active, paused, cancelling or cancelled', () => {
    for (const status of ['active', 'paused', 'cancelling', 'cancelled']) expect(outcomeNote(status, [t('running')], true)).toBeNull();
  });
  it('describes a fully successful project', () => {
    expect(outcomeNote('completed', [t('succeeded'), t('succeeded')], true)).toEqual({
      tone: 'info',
      text: 'Completed. Every task finished and its output was accepted.',
      artifactsLink: false,
    });
    expect(outcomeNote('completed', [t('succeeded', null, doc)], true)?.artifactsLink).toBe(true);
  });
  it('words security and QA tasks recorded before those agents could run, with the artifacts sentence (Phase 5 ux §9.4)', () => {
    expect(
      outcomeNote('completed', [t('succeeded', null, doc), t('blocked', 'dependency_not_runnable_until_phase_5'), t('blocked', 'role_not_runnable_until_phase_5')], true),
    ).toEqual({
      tone: 'info',
      text: 'Completed. The planning documents are saved, and 2 security or QA tasks were recorded before those agents could run; an owner or admin can retry them now.',
      artifactsLink: true,
    });
    expect(outcomeNote('completed', [t('succeeded'), t('blocked', 'role_not_runnable_until_phase_5')], false)?.text).toBe(
      'Completed. 1 security or QA task was recorded before those agents could run; an owner or admin can retry it now.',
    );
  });
  it('words legacy Phase 4 rows as a record, never a phase', () => {
    expect(outcomeNote('completed', [t('succeeded'), t('blocked', 'role_not_runnable_until_phase_4'), t('blocked', 'role_not_runnable_until_phase_5')], false)?.text).toBe(
      'Completed. 2 tasks are kept as a record: recorded before their roles could run; they’re listed below as blocked.',
    );
  });
  it('counts merged pull requests, links the repository, and adds accepted and open defects (Phase 4 ux §7.4, Phase 5 ux §9.4)', () => {
    const pr = (status: string) => ({ status: 'succeeded', blockedReason: null, latestPullRequest: { status } });
    expect(outcomeNote('completed', [t('succeeded', null, doc), pr('merged'), pr('merged'), t('blocked', 'role_not_runnable_until_phase_5')], true, undefined, undefined, { targetBranch: 'main', origin: 'created' })).toEqual({
      tone: 'info',
      text: 'Completed. 2 pull requests merged into main. 1 security or QA task was recorded before those agents could run; an owner or admin can retry it now.',
      artifactsLink: true,
      repositoryLink: true,
    });
    expect(outcomeNote('completed', [pr('merged')], true)?.text).toBe('Completed. 1 pull request merged into the target branch.');
    expect(outcomeNote('completed', [pr('merged')], true, undefined, undefined, { targetBranch: 'aico/todo', origin: 'linked' })?.text).toBe('Completed. 1 pull request merged into aico/todo.');
    expect(
      outcomeNote('completed', [pr('merged'), t('blocked', 'release_needs_template_repository')], true, undefined, undefined, { targetBranch: 'aico/todo', origin: 'linked' })?.text,
    ).toBe('Completed. 1 pull request merged into aico/todo. Its repository was linked, so it has no release.');
    expect(outcomeNote('completed', [pr('merged')], true, { accepted: 2, open: 1 }, undefined, { targetBranch: 'main', origin: 'created' })).toEqual({
      tone: 'info',
      text: 'Completed. 1 pull request merged into main. 2 defects were accepted by an owner or admin. 1 lower-severity defect remains open.',
      artifactsLink: false,
      repositoryLink: true,
      defectLinks: { accepted: true, open: true },
    });
  });
  it('explains a completed project whose technical plan was rejected', () => {
    const lead = { id: 'el', status: 'succeeded', blockedReason: null, parentTaskId: 'root', assigneeRole: 'ENGINEERING_LEAD', artifacts: doc };
    const rejected = { status: 'cancelled', blockedReason: 'plan_rejected', parentTaskId: 'el', assigneeRole: 'BACKEND' };
    expect(outcomeNote('completed', [lead, rejected, { ...rejected }], true)?.text).toBe(
      'Completed. The technical plan was rejected, so its 2 engineering tasks didn’t run. The planning documents are saved.',
    );
  });
  it('words legacy Phase 3 blocks as recorded, and counts all three reasons when mixed', () => {
    expect(outcomeNote('completed', [t('succeeded'), t('blocked', 'role_not_runnable_until_phase_3')], true)?.text).toBe(
      'Completed. 1 delegated task was recorded for roles that couldn’t run yet; it’s listed below as blocked.',
    );
    expect(
      outcomeNote('completed', [t('blocked', 'role_not_runnable_until_phase_3'), t('blocked', 'role_not_runnable_until_phase_3')], false)?.text,
    ).toBe('Completed. 2 delegated tasks were recorded for roles that couldn’t run yet; they’re listed below as blocked.');
    expect(
      outcomeNote('completed', [t('blocked', 'role_not_runnable_until_phase_3'), t('blocked', 'role_not_runnable_until_phase_5', [])], false)?.text,
    ).toBe('Completed. 2 tasks are kept as a record: recorded before their roles could run; they’re listed below as blocked.');
  });
  it('explains a completed project whose plan was rejected', () => {
    expect(outcomeNote('completed', [t('succeeded'), t('cancelled', 'plan_rejected')], true)?.text).toBe(
      'Completed. The CEO’s plan was rejected, so its 1 delegated task didn’t run.',
    );
    expect(outcomeNote('completed', [t('succeeded'), t('cancelled', 'plan_rejected'), t('cancelled', 'plan_rejected')], false)?.text).toBe(
      'Completed. The CEO’s plan was rejected, so its 2 delegated tasks didn’t run.',
    );
  });
  it('counts failed and blocked tasks of a failed project, with the next step for each role', () => {
    const manage = ' Retry a task to continue this project.';
    const viewer = ' An owner or admin can retry failed tasks.';
    expect(outcomeNote('failed', [t('failed'), t('blocked', 'dependency_not_satisfiable'), t('blocked', 'no_eligible_agent')], true)).toEqual({
      tone: 'destructive',
      text: `Failed. 1 task failed and 2 are blocked.${manage}`,
      artifactsLink: false,
    });
    expect(outcomeNote('failed', [t('failed'), t('failed')], false)?.text).toBe(`Failed. 2 tasks failed.${viewer}`);
    expect(outcomeNote('failed', [t('blocked', 'agent_unavailable')], true)?.text).toBe(`Failed. 1 task is blocked.${manage}`);
    for (const reason of ['role_not_runnable_until_phase_3', 'role_not_runnable_until_phase_4', 'role_not_runnable_until_phase_5']) {
      expect(outcomeNote('failed', [t('blocked', reason), t('failed')], true)?.text).toBe(`Failed. 1 task failed.${manage}`);
    }
  });
});

describe('outcomeNote: releases (Phase 6 ux §11.4)', () => {
  it('names the release in production, or why the release failed', () => {
    const completed = outcomeNote('completed', [], true, { accepted: 1, open: 0 }, { releaseId: 'r', finalTag: 'v0.1.0', failureShort: null });
    expect(completed?.text).toBe('Completed: v0.1.0 is in production. 1 defect was accepted by an owner or admin.');
    expect(completed?.releaseLink).toEqual({ releaseId: 'r', finalTag: 'v0.1.0' });
    expect(outcomeNote('failed', [], true, undefined, { releaseId: 'r', finalTag: null, failureShort: 'smoke tests kept failing on staging' })?.text).toBe(
      'The release failed: smoke tests kept failing on staging. An owner or admin can retry the release task.',
    );
  });
});
