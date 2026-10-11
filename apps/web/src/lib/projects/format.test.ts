import { describe, expect, it } from 'vitest';
import {
  failureExplanation,
  formatDuration,
  formatTokens,
  formatUsd,
  outcomeNote,
  compareUsd,
  usdPercent,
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
    expect(runStatusBadge('budget_exceeded')).toEqual({ label: 'Budget limit reached', variant: 'warning' });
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
  it('uses the budget sentence for budget runs and nothing for successful ones', () => {
    expect(failureExplanation({ status: 'budget_exceeded', failureCategory: null, failureMessage: null })).toBe(
      'Stopped by a budget limit. The output was not used.',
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
      'Why it failed: A document this task needed failed its integrity check or is missing, so the run stopped before any model call. No cost was recorded.',
    );
    expect(run('write_failed', 'Store unavailable.')).toBe(
      'Why it failed: The agent’s document couldn’t be saved, so its output wasn’t used. The model calls it made are paid for and included in the cost. Retrying runs the task again. Details: Store unavailable.',
    );
    expect(run(null)).toBe(
      'Why it failed: A stored document couldn’t be read or saved, so the run stopped and its output wasn’t used. Any model calls it made are included in the cost.',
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
  it('counts tasks waiting for Phase 4 and 5 roles, with the artifacts sentence and link when documents exist', () => {
    expect(
      outcomeNote('completed', [t('succeeded', null, doc), t('blocked', 'role_not_runnable_until_phase_4'), t('blocked', 'role_not_runnable_until_phase_5')], true),
    ).toEqual({
      tone: 'info',
      text: 'Completed. The planning documents are saved, and 2 tasks are waiting for roles that run in Phase 4 or 5; they’re listed below as blocked.',
      artifactsLink: true,
    });
    expect(outcomeNote('completed', [t('succeeded'), t('blocked', 'role_not_runnable_until_phase_4')], false)).toEqual({
      tone: 'info',
      text: 'Completed. 1 task is waiting for roles that run in Phase 4 or 5; it’s listed below as blocked.',
      artifactsLink: false,
    });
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
    ).toBe('Completed. 2 tasks are waiting for roles that run in Phase 4 or 5; they’re listed below as blocked.');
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

describe('usdPercent and compareUsd', () => {
  it('computes the share exactly and rounds down', () => {
    expect(usdPercent('3.120000', '10.00')).toBe(31);
    expect(usdPercent('7.999999', '10.00')).toBe(79);
    expect(usdPercent('8.000000', '10.00')).toBe(80);
    expect(usdPercent('10.400000', '10.00')).toBe(104);
    expect(usdPercent('0.000000', '10.00')).toBe(0);
    expect(usdPercent('1.000000', '0.00')).toBe(100);
    expect(usdPercent('0.000000', '0.00')).toBe(0);
  });
  it('compares decimal amounts exactly', () => {
    expect(compareUsd('10', '10.000000')).toBe(0);
    expect(compareUsd('9.99', '10.000000')).toBe(-1);
    expect(compareUsd('10.000001', '10.00')).toBe(1);
  });
});
