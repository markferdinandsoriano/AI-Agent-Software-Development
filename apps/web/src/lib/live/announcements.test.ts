import { describe, expect, it } from 'vitest';
import type { LiveEvent } from '@aico/shared';
import {
  type BoardSnapshot,
  describeActivityChanges,
  describeApprovalChanges,
  describeBoardChanges,
  describeBudgetChanges,
  liveFilter,
} from './announcements';

const board = (cards: [string, string, string][]): BoardSnapshot => ({ cards: cards.map(([id, title, column]) => ({ id, title, column })) });

describe('describeBoardChanges', () => {
  it('announces new cards and moves into attention columns, not into Pending or Queued', () => {
    const before = board([['a', 'Spec', 'queued'], ['b', 'Plan', 'pending']]);
    const after = board([['a', 'Spec', 'running'], ['b', 'Plan', 'queued'], ['c', 'New', 'pending']]);
    expect(describeBoardChanges(before, after)).toBe('1 new task. “Spec” moved to Running.');
    expect(describeBoardChanges(after, after)).toBe('');
  });
  it('caps moves at three, then counts', () => {
    const ids = ['1', '2', '3', '4', '5'];
    const before = board(ids.map((id) => [id, `T${id}`, 'queued']));
    const after = board(ids.map((id) => [id, `T${id}`, 'done']));
    expect(describeBoardChanges(before, after)).toBe('“T1” moved to Done. “T2” moved to Done. “T3” moved to Done. 2 more tasks moved.');
  });
  it('says only a count when more than 10 cards changed', () => {
    const ids = Array.from({ length: 11 }, (_, i) => String(i));
    expect(describeBoardChanges(board(ids.map((id) => [id, id, 'queued'])), board(ids.map((id) => [id, id, 'failed'])))).toBe('11 tasks changed.');
    expect(describeBoardChanges(board([]), board([['x', 'X', 'pending'], ['y', 'Y', 'pending']]))).toBe('2 new tasks.');
  });
});

describe('describeActivityChanges', () => {
  it('announces runs that start and finish, never costs', () => {
    const before = { running: [{ id: 'r1', agent: 'Bea', task: 'Spec' }], statuses: { r1: 'running' } };
    const after = { running: [{ id: 'r2', agent: 'Chief', task: 'Plan' }], statuses: { r1: 'succeeded', r2: 'running' } };
    expect(describeActivityChanges(before, after)).toBe('Chief started “Plan”. Bea finished “Spec”: succeeded.');
    expect(describeActivityChanges(after, after)).toBe('');
  });
  it('lower-cases the status word and caps at three', () => {
    const running = ['1', '2', '3', '4'].map((id) => ({ id, agent: `A${id}`, task: `T${id}` }));
    const before = { running, statuses: {} };
    const after = { running: [], statuses: { '1': 'timed_out', '2': 'budget_exceeded', '3': 'cancelled' } };
    expect(describeActivityChanges(before, after)).toBe(
      'A1 finished “T1”: timed out. A2 finished “T2”: budget limit reached. A3 finished “T3”: cancelled. 1 more run changed.',
    );
  });
});

describe('describeApprovalChanges', () => {
  it('announces new, decided and withdrawn plans', () => {
    const before = { items: [{ id: 'a', project: 'Launch', status: 'pending' }, { id: 'b', project: 'Spring', status: 'pending' }] };
    const after = {
      items: [
        { id: 'a', project: 'Launch', status: 'approved' },
        { id: 'b', project: 'Spring', status: 'cancelled' },
        { id: 'c', project: 'Autumn', status: 'pending' },
      ],
    };
    expect(describeApprovalChanges(before, after)).toBe(
      'Plan for “Launch” approved. Plan for “Spring” was withdrawn because the project was cancelled. New plan waiting for approval: “Autumn”.',
    );
    expect(describeApprovalChanges(after, { items: [{ id: 'c', project: 'Autumn', status: 'rejected' }] })).toBe('Plan for “Autumn” rejected.');
    expect(describeApprovalChanges(after, after)).toBe('');
  });
});

describe('describeBudgetChanges', () => {
  it('announces state crossings once, never amounts', () => {
    const before = { organizationState: 'near', agents: [{ id: '1', name: 'Bea', state: 'ok' }, { id: '2', name: 'Chief', state: 'near' }] };
    const after = { organizationState: 'over', agents: [{ id: '1', name: 'Bea', state: 'near' }, { id: '2', name: 'Chief', state: 'suspended' }] };
    expect(describeBudgetChanges(before, after)).toBe('The organization reached its daily cost limit. Bea is near its daily limit. Chief was suspended by a budget limit.');
    expect(describeBudgetChanges(after, after)).toBe('');
    expect(describeBudgetChanges(before, { ...before, agents: [{ id: '1', name: 'Bea', state: 'over' }] })).toBe('Bea reached its daily limit.');
  });
});

describe('liveFilter', () => {
  const e = (type: LiveEvent['type'], projectId?: string): LiveEvent => ({
    v: 1,
    organizationId: '0190a000-0000-7000-8000-000000000001',
    type,
    ...(projectId ? { projectId } : {}),
    at: '2026-10-10T09:00:00.000Z',
  });
  it('matches each page’s events only', () => {
    expect(liveFilter('project', 'p1')(e('task.status', 'p1'))).toBe(true);
    expect(liveFilter('project', 'p1')(e('task.status', 'p2'))).toBe(false);
    expect(liveFilter('project', 'p1')(e('budget.org_limit'))).toBe(true);
    expect(liveFilter('tasks')(e('task.status'))).toBe(true);
    expect(liveFilter('tasks')(e('run.cost'))).toBe(false);
    expect(liveFilter('activity')(e('run.cost'))).toBe(true);
    expect(liveFilter('activity')(e('task.status'))).toBe(false);
    expect(liveFilter('approvals')(e('project.status'))).toBe(true);
    expect(liveFilter('budget')(e('agent.status'))).toBe(true);
    expect(liveFilter('budget')(e('task.status'))).toBe(false);
    expect(liveFilter('nav')(e('approval.status'))).toBe(true);
    expect(liveFilter('nav')(e('task.status'))).toBe(false);
  });
});
