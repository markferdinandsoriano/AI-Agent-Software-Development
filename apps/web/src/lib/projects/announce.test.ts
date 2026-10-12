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

describe('describeStatusChanges: Phase 4 (ux §7.5)', () => {
  const el = { id: 'el', title: 'Write the technical plan', status: 'succeeded', parentTaskId: 'r', blockedReason: null, assigneeRole: 'ENGINEERING_LEAD', assigneeName: 'Eli Lead' };
  const root = { id: 'r', title: 'Plan', status: 'succeeded', parentTaskId: null, assigneeRole: 'CEO' };
  const eng = (id: string, title: string, status: string, extra: Partial<StatusSnapshot['tasks'][number]> = {}) => ({
    id,
    title,
    status,
    parentTaskId: 'el',
    blockedReason: null,
    assigneeRole: 'BACKEND',
    ...extra,
  });

  it('names the technical plan when its tasks wait, are approved or are rejected', () => {
    const waiting: StatusSnapshot = { project: 'active', tasks: [root, el, eng('a', 'API', 'awaiting_approval'), eng('b', 'Web', 'awaiting_approval')] };
    const before: StatusSnapshot = { project: 'active', tasks: [root, { ...el, status: 'running' }, eng('a', 'API', 'awaiting_approval'), eng('b', 'Web', 'awaiting_approval')] };
    expect(describeStatusChanges({ project: 'active', tasks: [root, { ...el, status: 'running' }] }, waiting)).toBe(
      'Eli Lead proposed 2 engineering tasks. The technical plan is waiting for approval. “Write the technical plan” succeeded.',
    );
    expect(describeStatusChanges(before, { project: 'active', tasks: [root, el, eng('a', 'API', 'pending'), eng('b', 'Web', 'pending')] })).toBe(
      'The technical plan was approved. “Write the technical plan” succeeded.',
    );
    expect(
      describeStatusChanges(waiting, {
        project: 'completed',
        tasks: [root, el, eng('a', 'API', 'cancelled', { blockedReason: 'plan_rejected' }), eng('b', 'Web', 'cancelled', { blockedReason: 'plan_rejected' })],
      }),
    ).toBe('The technical plan was rejected. Project completed.');
  });

  it('announces opened, merged and closed pull requests (at most two), never checks; a merge replaces the task’s success', () => {
    const before: StatusSnapshot = {
      project: 'active',
      tasks: [root, el, eng('a', 'API', 'running'), eng('b', 'Web', 'running', { pullRequest: { number: 1, status: 'open' } })],
    };
    const opened: StatusSnapshot = {
      project: 'active',
      tasks: [root, el, eng('a', 'API', 'running', { pullRequest: { number: 2, status: 'open' } }), eng('b', 'Web', 'running', { pullRequest: { number: 1, status: 'open' } })],
    };
    expect(describeStatusChanges(before, opened)).toBe('“API” opened pull request #2.');
    const merged: StatusSnapshot = {
      project: 'active',
      tasks: [root, el, eng('a', 'API', 'succeeded', { pullRequest: { number: 2, status: 'merged' } }), eng('b', 'Web', 'running', { pullRequest: { number: 1, status: 'closed' } })],
    };
    expect(describeStatusChanges(opened, merged)).toBe('Pull request #2 for “API” merged. Pull request #1 for “Web” closed.');
    const three: StatusSnapshot = {
      project: 'active',
      tasks: [
        root,
        el,
        eng('a', 'API', 'running', { pullRequest: { number: 3, status: 'open' } }),
        eng('b', 'Web', 'running', { pullRequest: { number: 4, status: 'open' } }),
        eng('c', 'Docs', 'running', { pullRequest: { number: 5, status: 'open' } }),
      ],
    };
    expect(describeStatusChanges({ ...three, tasks: three.tasks.map((t) => ({ ...t, pullRequest: null })) }, three)).toBe(
      '“API” opened pull request #3. “Web” opened pull request #4. 1 more pull request changed.',
    );
  });
});

describe('describeStatusChanges: quality gates (Phase 5 ux §9.4)', () => {
  it('says a task waits for a quality-gate decision, never a plan', () => {
    const task = (status: string) => ({ id: 't', title: 'Build the API', status, parentTaskId: 'p', approvalKind: status === 'awaiting_approval' ? 'quality_gate' : null });
    expect(describeStatusChanges({ project: 'active', tasks: [task('running')] }, { project: 'active', tasks: [task('awaiting_approval')] })).toBe(
      '“Build the API” is waiting for a quality-gate decision.',
    );
    expect(describeStatusChanges({ project: 'active', tasks: [task('awaiting_approval')] }, { project: 'active', tasks: [task('pending')] })).toBe('');
  });
});

describe('describeStatusChanges: releases (Phase 6 ux §11.4)', () => {
  const base = { project: 'active', tasks: [] };
  it('announces only a cut, a decision wait, production and a failure', () => {
    const release = { name: 'Beacon', tag: 'v0.1.0-rc.1', status: 'verifying', phase: 'smoke' };
    expect(describeStatusChanges({ ...base, release: null }, { ...base, release })).toBe('Release v0.1.0-rc.1 for “Beacon”: candidate cut.');
    expect(describeStatusChanges({ ...base, release }, { ...base, release: { ...release, phase: 'reviewing' } })).toBe('');
    expect(describeStatusChanges({ ...base, release }, { ...base, release: { ...release, status: 'verified', phase: 'awaiting_approval' } })).toBe(
      'Release v0.1.0-rc.1 for “Beacon”: waiting for a production decision.',
    );
    expect(describeStatusChanges({ ...base, release }, { ...base, release: { ...release, status: 'released', phase: null } })).toBe('Release v0.1.0-rc.1 for “Beacon”: in production.');
  });

  it('doesn’t call a production decision a plan waiting for approval', () => {
    const task = { id: 't', title: 'Release the project', status: 'running', parentTaskId: 'l', approvalKind: null };
    const lead = { id: 'l', title: 'Plan', status: 'succeeded', parentTaskId: 'c', assigneeRole: 'ENGINEERING_LEAD' };
    expect(
      describeStatusChanges({ project: 'active', tasks: [lead, task] }, { project: 'active', tasks: [lead, { ...task, status: 'awaiting_approval', approvalKind: 'production_release' }] }),
    ).toBe('');
  });
});

describe('describeStatusChanges: waiting for a usage window (Phase 7 ux §2.4)', () => {
  const snap = (status: string, waiting: string | null) => ({ project: 'active', tasks: [{ id: 't', title: 'Spec', status, parentTaskId: 'p', waiting }] });
  it('announces a task gaining a wait once, instead of “is queued”', () => {
    expect(describeStatusChanges(snap('running', null), snap('queued', 'anthropic|five_hour'))).toBe('“Spec” is waiting for the Claude 5-hour window to reset.');
    expect(describeStatusChanges(snap('queued', 'anthropic|five_hour'), snap('queued', 'anthropic|five_hour'))).toBe('');
    expect(describeStatusChanges(snap('queued', null), snap('queued', 'openai|seven_day'))).toBe('“Spec” is waiting for the Codex weekly window to reset.');
    // Losing the wait is said only through the status change that follows.
    expect(describeStatusChanges(snap('queued', 'openai|seven_day'), snap('running', null))).toBe('“Spec” is running.');
  });
});
