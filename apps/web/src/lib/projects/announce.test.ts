import { describe, expect, it } from 'vitest';
import { describeStatusChanges, type StatusSnapshot } from './announce';

const snap = (project: string, tasks: [string, string, string, string | null][]): StatusSnapshot => ({
  project,
  tasks: tasks.map(([id, title, status, parentTaskId]) => ({ id, title, status, parentTaskId })),
});

describe('describeStatusChanges', () => {
  it('announces nothing when no status changed', () => {
    const a = snap('active', [['r', 'Launch plan', 'running', null]]);
    expect(describeStatusChanges(a, snap('active', [['r', 'Launch plan', 'running', null]]))).toBe('');
  });

  it('announces new delegations, then task changes, then the project outcome', () => {
    const before = snap('active', [['r', 'Launch plan', 'running', null]]);
    const after = snap('active', [
      ['r', 'Launch plan', 'succeeded', null],
      ['a', 'Requirements for Launch plan', 'queued', 'r'],
      ['b', 'Backlog', 'blocked', 'r'],
    ]);
    expect(describeStatusChanges(before, after)).toBe(
      'The CEO delegated 2 tasks. “Launch plan” succeeded. “Requirements for Launch plan” is queued. “Backlog” is blocked.',
    );
    const done = snap('completed', [
      ['r', 'Launch plan', 'succeeded', null],
      ['a', 'Requirements for Launch plan', 'succeeded', 'r'],
      ['b', 'Backlog', 'blocked', 'r'],
    ]);
    expect(describeStatusChanges(after, done)).toBe('“Requirements for Launch plan” succeeded. Project completed.');
  });

  it('uses singular wording and never announces pending', () => {
    const before = snap('active', [['r', 'Plan', 'succeeded', null]]);
    const after = snap('active', [
      ['r', 'Plan', 'succeeded', null],
      ['a', 'Spec', 'pending', 'r'],
    ]);
    expect(describeStatusChanges(before, after)).toBe('The CEO delegated 1 task.');
  });

  it('words every status and summarises more than three changes', () => {
    const before = snap('active', [
      ['1', 'A', 'queued', null],
      ['2', 'B', 'queued', null],
      ['3', 'C', 'queued', null],
      ['4', 'D', 'queued', null],
      ['5', 'E', 'queued', null],
    ]);
    const after = snap('failed', [
      ['1', 'A', 'running', null],
      ['2', 'B', 'failed', null],
      ['3', 'C', 'cancelled', null],
      ['4', 'D', 'blocked', null],
      ['5', 'E', 'succeeded', null],
    ]);
    expect(describeStatusChanges(before, after)).toBe('“A” is running. “B” failed. “C” was cancelled. 2 more tasks changed. Project failed.');
  });
});
