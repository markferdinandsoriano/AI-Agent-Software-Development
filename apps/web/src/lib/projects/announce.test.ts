import { describe, expect, it } from 'vitest';
import { describeStatusChanges, type StatusSnapshot } from './announce';

const snap = (project: string, tasks: ([string, string, string, string | null] | [string, string, string, string | null, string])[]): StatusSnapshot => ({
  project,
  tasks: tasks.map(([id, title, status, parentTaskId, blockedReason]) => ({ id, title, status, parentTaskId, blockedReason: blockedReason ?? null })),
});

describe('describeStatusChanges', () => {
  it('announces the Eng Lead’s engineering tasks as one sentence, never one per task', () => {
    const el = { id: 'el', title: 'Write the technical plan', status: 'running', parentTaskId: 'r', blockedReason: null, assigneeRole: 'ENGINEERING_LEAD', assigneeName: 'Eli Lead' };
    const before: StatusSnapshot = { project: 'active', tasks: [{ id: 'r', title: 'Plan', status: 'succeeded', parentTaskId: null }, el] };
    const children = Array.from({ length: 40 }, (_, i) => ({
      id: `e${i}`,
      title: `Engineering ${i}`,
      status: 'blocked',
      parentTaskId: 'el',
      blockedReason: 'role_not_runnable_until_phase_4',
      assigneeRole: 'FRONTEND',
      assigneeName: null,
    }));
    const after: StatusSnapshot = { project: 'completed', tasks: [before.tasks[0]!, { ...el, status: 'succeeded' }, ...children] };
    expect(describeStatusChanges(before, after)).toBe('Eli Lead proposed 40 engineering tasks. “Write the technical plan” succeeded. Project completed.');
  });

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
      'The CEO delegated 2 tasks. “Launch plan” succeeded.',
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

  it('announces a plan waiting for approval instead of each delegated task', () => {
    const before = snap('active', [['r', 'Launch plan', 'running', null]]);
    const after = snap('active', [
      ['r', 'Launch plan', 'succeeded', null],
      ['a', 'Spec', 'awaiting_approval', 'r'],
      ['b', 'Backlog', 'blocked', 'r'],
    ]);
    expect(describeStatusChanges(before, after)).toBe('The CEO delegated 2 tasks. The plan is waiting for approval. “Launch plan” succeeded.');
  });

  it('announces an approved plan once, then the task changes', () => {
    const before = snap('active', [
      ['r', 'Launch plan', 'succeeded', null],
      ['a', 'Requirements for Launch plan', 'awaiting_approval', 'r'],
      ['c', 'Other', 'awaiting_approval', 'r'],
    ]);
    const after = snap('active', [
      ['r', 'Launch plan', 'succeeded', null],
      ['a', 'Requirements for Launch plan', 'queued', 'r'],
      ['c', 'Other', 'pending', 'r'],
    ]);
    expect(describeStatusChanges(before, after)).toBe('The plan was approved. “Requirements for Launch plan” is queued.');
  });

  it('announces a rejected plan without a sentence per cancelled task', () => {
    const before = snap('active', [
      ['r', 'Launch plan', 'succeeded', null],
      ['a', 'Spec', 'awaiting_approval', 'r'],
    ]);
    const after = snap('completed', [
      ['r', 'Launch plan', 'succeeded', null],
      ['a', 'Spec', 'cancelled', 'r', 'plan_rejected'],
    ]);
    expect(describeStatusChanges(before, after)).toBe('The plan was rejected. Project completed.');
  });

  it('announces pause, resume, cancel and reopen, each once', () => {
    const t: [string, string, string, string | null] = ['r', 'Launch plan', 'running', null];
    expect(describeStatusChanges(snap('active', [t]), snap('paused', [t]))).toBe('Project paused.');
    expect(describeStatusChanges(snap('paused', [t]), snap('paused', [t]))).toBe('');
    expect(describeStatusChanges(snap('paused', [t]), snap('active', [t]))).toBe('Project resumed.');
    expect(describeStatusChanges(snap('active', [t]), snap('cancelling', [t]))).toBe('Cancelling the project.');
    expect(describeStatusChanges(snap('cancelling', [t]), snap('cancelled', [['r', 'Launch plan', 'cancelled', null]]))).toBe('Project cancelled.');
    expect(
      describeStatusChanges(snap('failed', [['r', 'Requirements', 'failed', null]]), snap('active', [['r', 'Requirements', 'queued', null]])),
    ).toBe('“Requirements” is queued. Project reopened.');
  });

  it('collapses a bulk cancel into the project sentence', () => {
    const ids = Array.from({ length: 11 }, (_, i) => String(i));
    const before = snap('active', ids.map((id) => [id, `T${id}`, 'queued', null] as [string, string, string, string | null]));
    const after = snap('cancelled', ids.map((id) => [id, `T${id}`, 'cancelled', null] as [string, string, string, string | null]));
    expect(describeStatusChanges(before, after)).toBe('Project cancelled.');
  });
});
