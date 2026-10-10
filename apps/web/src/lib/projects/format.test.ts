import { describe, expect, it } from 'vitest';
import {
  failureExplanation,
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
  });
  it('maps task statuses', () => {
    expect(taskStatusBadge('pending')).toEqual({ label: 'Waiting', variant: 'neutral' });
    expect(taskStatusBadge('queued')).toEqual({ label: 'Queued', variant: 'neutral' });
    expect(taskStatusBadge('running')).toEqual({ label: 'Running', variant: 'outline' });
    expect(taskStatusBadge('succeeded')).toEqual({ label: 'Succeeded', variant: 'success' });
    expect(taskStatusBadge('failed')).toEqual({ label: 'Failed', variant: 'destructive' });
    expect(taskStatusBadge('blocked')).toEqual({ label: 'Blocked', variant: 'warning' });
    expect(taskStatusBadge('cancelled')).toEqual({ label: 'Cancelled', variant: 'neutral' });
  });
  it('maps run statuses', () => {
    expect(runStatusBadge('timed_out')).toEqual({ label: 'Timed out', variant: 'destructive' });
    expect(runStatusBadge('budget_exceeded')).toEqual({ label: 'Budget limit reached', variant: 'warning' });
  });
  it('shows unknown values as neutral raw text', () => {
    expect(taskStatusBadge('paused')).toEqual({ label: 'paused', variant: 'neutral' });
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
});

describe('outcomeNote', () => {
  const t = (status: string, blockedReason: string | null = null) => ({ status, blockedReason, parentTaskId: 'root' });
  it('is null while the project is active', () => {
    expect(outcomeNote('active', [t('running')])).toBeNull();
  });
  it('describes a fully successful project', () => {
    expect(outcomeNote('completed', [t('succeeded'), t('succeeded')])).toEqual({
      tone: 'info',
      text: 'Completed. Every task finished and its output was accepted.',
    });
  });
  it('counts delegated tasks waiting for Phase 3 roles', () => {
    expect(outcomeNote('completed', [t('succeeded'), t('blocked', 'role_not_runnable_until_phase_3')])?.text).toBe(
      'Completed. 1 delegated task is waiting for roles that run in Phase 3; they’re listed below as blocked.',
    );
    expect(
      outcomeNote('completed', [t('blocked', 'role_not_runnable_until_phase_3'), t('blocked', 'role_not_runnable_until_phase_3')])?.text,
    ).toBe('Completed. 2 delegated tasks are waiting for roles that run in Phase 3; they’re listed below as blocked.');
  });
  it('counts failed and blocked tasks of a failed project, omitting zero parts', () => {
    const tail = ' Nothing else will run for this project in this version; retrying and resuming arrive in Phase 2B.';
    expect(outcomeNote('failed', [t('failed'), t('blocked', 'dependency_not_satisfiable'), t('blocked', 'no_eligible_agent')])).toEqual({
      tone: 'destructive',
      text: `Failed. 1 task failed and 2 are blocked.${tail}`,
    });
    expect(outcomeNote('failed', [t('failed'), t('failed')])?.text).toBe(`Failed. 2 tasks failed.${tail}`);
    expect(outcomeNote('failed', [t('blocked', 'agent_unavailable')])?.text).toBe(`Failed. 1 task is blocked.${tail}`);
    expect(outcomeNote('failed', [t('blocked', 'role_not_runnable_until_phase_3'), t('failed')])?.text).toBe(`Failed. 1 task failed.${tail}`);
  });
});
