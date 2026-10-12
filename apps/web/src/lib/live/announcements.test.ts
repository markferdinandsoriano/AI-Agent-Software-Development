import { describe, expect, it } from 'vitest';
import type { LiveEvent } from '@aico/shared';
import {
  type ArtifactsSnapshot,
  type BoardSnapshot,
  type ConversationsSnapshot,
  describeActivityChanges,
  describeArtifactChanges,
  describeHandoffChanges,
  describeApprovalChanges,
  describeDefectChanges,
  describeDefectListChanges,
  describeBoardChanges,
  describeUsageChanges,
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
  it('doesn’t announce review runs starting, and ends them with the review word (Phase 5 ux §13.1)', () => {
    const before = { running: [{ id: 'r1', agent: 'Sam', task: 'API', purpose: 'security_review' }], statuses: { r1: 'running' } };
    const after = { running: [{ id: 'r2', agent: 'Quinn', task: 'API', purpose: 'qa_review' }], statuses: { r1: 'succeeded', r2: 'running' } };
    expect(describeActivityChanges(before, after)).toBe('Sam’s security review of “API” finished.');
  });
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
      'A1 finished “T1”: timed out. A2 finished “T2”: run limit reached. A3 finished “T3”: cancelled. 1 more run changed.',
    );
  });
});

describe('describeApprovalChanges: quality gates (Phase 5 ux §7.6)', () => {
  it('names the task in each sentence', () => {
    const before = {
      items: [
        { id: 'a', project: 'Launch', status: 'pending', kind: 'quality_gate', task: 'Build the API' },
        { id: 'b', project: 'Launch', status: 'pending', kind: 'quality_gate', task: 'Build the web' },
      ],
    };
    const after = {
      items: [
        { id: 'a', project: 'Launch', status: 'approved', kind: 'quality_gate', task: 'Build the API' },
        { id: 'b', project: 'Launch', status: 'cancelled', kind: 'quality_gate', task: 'Build the web' },
        { id: 'c', project: 'Spring', status: 'pending', kind: 'quality_gate', task: 'Harden auth' },
      ],
    };
    expect(describeApprovalChanges(before, after)).toBe(
      'Quality gate for “Build the API” accepted. Quality gate for “Build the web” was withdrawn because the project was cancelled. New quality gate waiting for a decision: “Harden auth” in “Spring”.',
    );
    expect(describeApprovalChanges({ items: [{ ...before.items[0]! }] }, { items: [{ ...before.items[0]!, status: 'rejected' }] })).toBe(
      'Quality gate for “Build the API” rejected.',
    );
  });
});

describe('describeApprovalChanges: technical plans (Phase 4 ux §6.7)', () => {
  it('names the technical plan in each sentence', () => {
    const before = {
      items: [
        { id: 'a', project: 'Launch', status: 'pending', kind: 'technical_plan' },
        { id: 'b', project: 'Spring', status: 'pending', kind: 'technical_plan' },
        { id: 'd', project: 'Winter', status: 'pending', kind: 'technical_plan' },
      ],
    };
    const after = {
      items: [
        { id: 'a', project: 'Launch', status: 'approved', kind: 'technical_plan' },
        { id: 'b', project: 'Spring', status: 'rejected', kind: 'technical_plan' },
        { id: 'd', project: 'Winter', status: 'cancelled', kind: 'technical_plan' },
        { id: 'c', project: 'Autumn', status: 'pending', kind: 'technical_plan' },
      ],
    };
    expect(describeApprovalChanges(before, after)).toBe(
      'Technical plan for “Launch” approved. Technical plan for “Spring” rejected. Technical plan for “Winter” was withdrawn because the project was cancelled. 1 more approval changed.',
    );
    expect(describeApprovalChanges({ items: [] }, { items: [{ id: 'c', project: 'Autumn', status: 'pending', kind: 'technical_plan' }] })).toBe(
      'New technical plan waiting for approval: “Autumn”.',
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

describe('describeBoardChanges: waiting cards (Phase 7 ux §2.4)', () => {
  it('announces a card gaining a wait once', () => {
    const before = { cards: [{ id: 'a', title: 'Spec', column: 'running', waiting: null }] };
    const after = { cards: [{ id: 'a', title: 'Spec', column: 'queued', waiting: 'anthropic|five_hour' }] };
    expect(describeBoardChanges(before, after)).toBe('“Spec” is waiting for the Claude 5-hour window to reset.');
    expect(describeBoardChanges(after, after)).toBe('');
  });
});

describe('describeActivityChanges: deferred runs (Phase 7 ux §2.4)', () => {
  it('words a deferral as waiting, with the window when the run names it', () => {
    const before = { running: [{ id: 'r1', agent: 'Bea', task: 'Spec' }, { id: 'r2', agent: 'Chief', task: 'Plan' }], statuses: {} };
    const after = {
      running: [],
      statuses: { r1: 'deferred', r2: 'deferred' },
      deferrals: { r1: { provider: 'anthropic', window: 'five_hour' }, r2: { provider: 'openai', window: null } },
    };
    expect(describeActivityChanges(before, after)).toBe('Bea’s run on “Spec” is waiting for the Claude 5-hour window. Chief’s run on “Plan” is waiting for a usage window.');
  });
});

describe('describeUsageChanges (Phase 7 ux §2.4)', () => {
  const snap = (...providers: [string, string, string | null][]) => ({ providers: providers.map(([provider, state, window]) => ({ provider, state, window })) });
  it('announces reaching and leaving the limit, and nearing it, once each', () => {
    expect(describeUsageChanges(snap(['anthropic', 'normal', null], ['openai', 'near', null]), snap(['anthropic', 'near', null], ['openai', 'limit_reached', 'seven_day']))).toBe(
      'Claude is close to its usage limit. Codex reached its weekly window limit. New Codex runs wait for the reset.',
    );
    expect(describeUsageChanges(snap(['openai', 'limit_reached', 'five_hour']), snap(['openai', 'normal', null]))).toBe('Codex runs can start again.');
    expect(describeUsageChanges(snap(['openai', 'limit_reached', 'five_hour']), snap(['openai', 'near', null]))).toBe('Codex runs can start again.');
  });
  it('stays silent for a first observation, unchanged states and a Viewer', () => {
    expect(describeUsageChanges(snap(['anthropic', 'no_data', null]), snap(['anthropic', 'near', null]))).toBe('');
    expect(describeUsageChanges(snap(['anthropic', 'near', null]), snap(['anthropic', 'near', null]))).toBe('');
    expect(describeUsageChanges(snap(), snap())).toBe('');
  });
  it('caps at three, then counts the rest', () => {
    const before = snap(['a', 'normal', null], ['b', 'normal', null], ['c', 'normal', null], ['d', 'normal', null]);
    const after = snap(['a', 'near', null], ['b', 'near', null], ['c', 'near', null], ['d', 'near', null]);
    expect(describeUsageChanges(before, after)).toBe('a is close to its usage limit. b is close to its usage limit. c is close to its usage limit. 1 more change.');
  });
});

describe('liveFilter: Phase 4 pages (ux §2.1)', () => {
  const ev = (type: LiveEvent['type'], ids: Partial<LiveEvent> = {}): LiveEvent => ({
    v: 1,
    organizationId: '0190a000-0000-7000-8000-000000000001',
    type,
    at: '2026-10-10T09:00:00.000Z',
    ...ids,
  });
  it('follows one repository: its status, its pull requests and their checks', () => {
    const matches = liveFilter('repository', { repositoryId: 'r1' });
    expect(matches(ev('repository.status', { repositoryId: 'r1' }))).toBe(true);
    expect(matches(ev('pull_request.status', { repositoryId: 'r1' }))).toBe(true);
    expect(matches(ev('check_run.created', { repositoryId: 'r1' }))).toBe(true);
    expect(matches(ev('pull_request.status', { repositoryId: 'r2' }))).toBe(false);
    expect(matches(ev('task.status', { repositoryId: 'r1' }))).toBe(false);
    // Fallback: an event without the id refreshes the page.
    expect(matches(ev('pull_request.status'))).toBe(true);
  });
  it('follows one pull request: it and its task’s other attempts, its checks, and its task and dependency tasks', () => {
    const matches = liveFilter('pullRequest', { pullRequestId: 'pr1', taskIds: ['t1', 'dep1'] });
    expect(matches(ev('pull_request.status', { pullRequestId: 'pr1', taskId: 't1' }))).toBe(true);
    expect(matches(ev('pull_request.status', { pullRequestId: 'pr2', taskId: 't1' }))).toBe(true);
    expect(matches(ev('pull_request.status', { pullRequestId: 'pr3', taskId: 'dep1' }))).toBe(false);
    expect(matches(ev('check_run.created', { pullRequestId: 'pr1' }))).toBe(true);
    expect(matches(ev('check_run.created', { pullRequestId: 'pr2' }))).toBe(false);
    expect(matches(ev('task.status', { taskId: 'dep1' }))).toBe(true);
    expect(matches(ev('run.status', { taskId: 't1' }))).toBe(true);
    expect(matches(ev('run.status', { taskId: 'other' }))).toBe(false);
    expect(matches(ev('repository.status', { repositoryId: 'r1' }))).toBe(false);
    expect(liveFilter('pullRequest')(ev('check_run.created', { pullRequestId: 'pr1' }))).toBe(false);
  });
  it('follows a pull request’s reviews, defects and quality-gate approval (Phase 5 ux §2.1)', () => {
    const matches = liveFilter('pullRequest', { pullRequestId: 'pr1', taskIds: ['t1'], projectId: 'p1' });
    expect(matches(ev('review.created', { pullRequestId: 'pr1' }))).toBe(true);
    expect(matches(ev('review.created', { pullRequestId: 'pr2' }))).toBe(false);
    expect(matches(ev('defect.status', { pullRequestId: 'pr1' }))).toBe(true);
    expect(matches(ev('defect.status', { pullRequestId: 'pr2' }))).toBe(false);
    expect(matches(ev('approval.status', { projectId: 'p1' }))).toBe(true);
    expect(matches(ev('approval.status', { projectId: 'p2' }))).toBe(false);
  });
  it('follows the defects list by its filters, and one defect by id and project', () => {
    expect(liveFilter('defects')(ev('defect.status', { projectId: 'p1' }))).toBe(true);
    expect(liveFilter('defects')(ev('run.status', { projectId: 'p1' }))).toBe(false);
    const filtered = liveFilter('defects', { projectId: 'p1', pullRequestId: 'pr1' });
    expect(filtered(ev('defect.status', { projectId: 'p1', pullRequestId: 'pr1' }))).toBe(true);
    expect(filtered(ev('defect.status', { projectId: 'p2', pullRequestId: 'pr1' }))).toBe(false);
    expect(filtered(ev('defect.status', { projectId: 'p1', pullRequestId: 'pr2' }))).toBe(false);
    const one = liveFilter('defect', { defectId: 'd1', projectId: 'p1' });
    expect(one(ev('defect.status', { defectId: 'd1', projectId: 'p1' }))).toBe(true);
    expect(one(ev('defect.status', { defectId: 'd2', projectId: 'p1' }))).toBe(false);
    expect(one(ev('approval.status', { projectId: 'p1' }))).toBe(true);
    expect(one(ev('approval.status', { projectId: 'p2' }))).toBe(false);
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
    expect(liveFilter('project', 'p1')(e('agent.status'))).toBe(false);
    expect(liveFilter('tasks')(e('task.status'))).toBe(true);
    expect(liveFilter('tasks')(e('run.cost'))).toBe(false);
    expect(liveFilter('activity')(e('run.cost'))).toBe(true);
    expect(liveFilter('activity')(e('task.status'))).toBe(false);
    expect(liveFilter('approvals')(e('project.status'))).toBe(true);
    expect(liveFilter('usage')(e('agent.status'))).toBe(true);
    expect(liveFilter('usage')(e('run.status'))).toBe(true);
    expect(liveFilter('usage')(e('run.cost'))).toBe(true);
    expect(liveFilter('usage')(e('task.status'))).toBe(false);
    expect(liveFilter('nav')(e('approval.status'))).toBe(true);
    expect(liveFilter('nav')(e('task.status'))).toBe(false);
    expect(liveFilter('artifacts')(e('artifact.created', 'p1'))).toBe(true);
    expect(liveFilter('artifacts')(e('task.status', 'p1'))).toBe(false);
    for (const type of ['task.status', 'run.status', 'artifact.created', 'project.status'] as const) {
      expect(liveFilter('conversations', 'p1')(e(type, 'p1'))).toBe(true);
      expect(liveFilter('conversations', 'p1')(e(type, 'p2'))).toBe(false);
    }
    expect(liveFilter('conversations', 'p1')(e('run.cost', 'p1'))).toBe(false);
    expect(liveFilter('conversations')(e('task.status', 'p1'))).toBe(false);
    expect(liveFilter('tasks')(e('pull_request.status'))).toBe(true);
    expect(liveFilter('repositories')(e('repository.status'))).toBe(true);
    expect(liveFilter('repositories')(e('pull_request.status'))).toBe(true);
    expect(liveFilter('repositories')(e('check_run.created'))).toBe(false);
    expect(liveFilter('repositories')(e('task.status'))).toBe(false);
  });
});

describe('describeArtifactChanges', () => {
  const snap = (items: [string, string, string][], newest = true): ArtifactsSnapshot => ({
    newest,
    items: items.map(([id, kind, title]) => ({ id, kind, title })),
  });
  it('announces each new artifact once, at most three, then a count', () => {
    const before = snap([['a', 'requirements', 'Specify requirements']]);
    expect(describeArtifactChanges(before, snap([['b', 'backlog', 'Plan the backlog'], ['a', 'requirements', 'Specify requirements']]))).toBe(
      'New backlog: “Plan the backlog”.',
    );
    const many = snap([
      ['f', 'technical_plan', 'F'],
      ['e', 'backlog', 'E'],
      ['d', 'requirements', 'D'],
      ['c', 'requirements', 'C'],
      ['b', 'requirements', 'B'],
      ['a', 'requirements', 'Specify requirements'],
    ]);
    expect(describeArtifactChanges(before, many)).toBe('New technical plan: “F”. New backlog: “E”. New requirements: “D”. 2 more new artifacts.');
    expect(describeArtifactChanges(before, before)).toBe('');
  });
  it('announces nothing on an older page', () => {
    expect(describeArtifactChanges(snap([], false), snap([['b', 'backlog', 'B']], false))).toBe('');
  });
});

describe('describeHandoffChanges', () => {
  type Entry = ConversationsSnapshot['entries'][number];
  const entry = (overrides: Partial<Entry> & Pick<Entry, 'id' | 'title'>): Entry => ({
    status: 'pending',
    fromRole: 'CEO',
    fromName: 'Ada',
    toName: 'Brook',
    artifactsOut: [],
    ...overrides,
  });
  const root = entry({ id: 'r', title: 'Spring launch', status: 'succeeded', fromRole: null, fromName: 'Olive Owner', toName: 'Ada' });
  it('announces new entries, status changes of existing ones, new documents and the project change, in that order', () => {
    const ba = entry({ id: 'ba', title: 'Specify requirements', status: 'running' });
    const before: ConversationsSnapshot = { project: 'active', entries: [root, ba] };
    const after: ConversationsSnapshot = {
      project: 'active',
      entries: [
        root,
        { ...ba, status: 'succeeded', artifactsOut: [{ id: 'x', kind: 'requirements', version: 1 }] },
        entry({ id: 'pm', title: 'Plan the backlog', toName: 'Pat' }),
      ],
    };
    expect(describeHandoffChanges(before, after)).toBe(
      'Ada handed “Plan the backlog” to Pat. “Specify requirements” succeeded. Requirements version 1 is ready.',
    );
  });
  it('collapses new engineering tasks into one sentence and ends with the project outcome', () => {
    const el = entry({ id: 'el', title: 'Write the technical plan', status: 'running', toName: 'Eli' });
    const before: ConversationsSnapshot = { project: 'active', entries: [root, el] };
    const engineering = Array.from({ length: 5 }, (_, i) =>
      entry({ id: `e${i}`, title: `E${i}`, status: 'blocked', fromRole: 'ENGINEERING_LEAD', fromName: 'Eli', toName: 'Frontend Developer' }),
    );
    const after: ConversationsSnapshot = {
      project: 'completed',
      entries: [root, { ...el, status: 'succeeded', artifactsOut: [{ id: 'y', kind: 'technical_plan', version: 1 }] }, ...engineering],
    };
    expect(describeHandoffChanges(before, after)).toBe(
      'Eli handed off 5 engineering tasks. “Write the technical plan” succeeded. Technical plan version 1 is ready. Project completed.',
    );
  });
  it('never announces pending or queued, and caps status sentences at three', () => {
    const entries = ['a', 'b', 'c', 'd', 'e'].map((id) => entry({ id, title: id.toUpperCase(), status: 'pending' }));
    const before: ConversationsSnapshot = { project: 'active', entries };
    const after: ConversationsSnapshot = {
      project: 'failed',
      entries: [
        { ...entries[0]!, status: 'queued' },
        { ...entries[1]!, status: 'running' },
        { ...entries[2]!, status: 'failed' },
        { ...entries[3]!, status: 'blocked' },
        { ...entries[4]!, status: 'succeeded' },
      ],
    };
    expect(describeHandoffChanges(before, after)).toBe('“B” is running. “C” failed. “D” is blocked. 1 more handoff changed. Project failed.');
  });
});

describe('defect announcements (Phase 5 ux §6.3, §6.6)', () => {
  it('counts new and changed defects on the first page only', () => {
    const before = { newest: true, items: [{ id: 'a', status: 'open' }, { id: 'b', status: 'open' }] };
    const after = { newest: true, items: [{ id: 'c', status: 'open' }, { id: 'a', status: 'fixed' }, { id: 'b', status: 'accepted' }] };
    expect(describeDefectListChanges(before, after)).toBe('1 new defect. 2 defects changed status.');
    expect(describeDefectListChanges({ ...before, newest: false }, { ...after, newest: false })).toBe('');
  });
  it('says what a defect became', () => {
    expect(describeDefectChanges({ status: 'open' }, { status: 'wont_fix' })).toBe('Defect marked won’t fix.');
    expect(describeDefectChanges({ status: 'open' }, { status: 'accepted' })).toBe('Defect marked accepted.');
    expect(describeDefectChanges({ status: 'open' }, { status: 'fixed' })).toBe('This defect is now fixed.');
    expect(describeDefectChanges({ status: 'open' }, { status: 'open' })).toBe('');
  });
});

describe('liveFilter: Phase 6 pages (ux §2.1)', () => {
  const event = (type: string, extra: Record<string, string> = {}) => ({ type, at: '2026-10-11T00:00:00.000Z', ...extra }) as unknown as LiveEvent;
  it('follows releases, a release, environments and an environment', () => {
    expect(liveFilter('releases', { projectId: 'p' })(event('release.status', { projectId: 'p' }))).toBe(true);
    expect(liveFilter('releases', { projectId: 'p' })(event('release.status', { projectId: 'q' }))).toBe(false);
    const release = liveFilter('release', { releaseId: 'r', projectId: 'p' });
    expect(release(event('release_review.created', { releaseId: 'r' }))).toBe(true);
    expect(release(event('release_review.created', { releaseId: 'x' }))).toBe(false);
    expect(release(event('release.status', { releaseId: 'x', projectId: 'p' }))).toBe(true);
    expect(release(event('deployment.status', { projectId: 'p' }))).toBe(true);
    expect(release(event('run.status', { projectId: 'p' }))).toBe(false);
    expect(liveFilter('environments')(event('environment.status', { projectId: 'p' }))).toBe(true);
    const environment = liveFilter('environment', { environmentId: 'e', projectId: 'p' });
    expect(environment(event('deployment.status', { environmentId: 'e' }))).toBe(true);
    expect(environment(event('deployment.status', { environmentId: 'f' }))).toBe(false);
    expect(environment(event('approval.status', { projectId: 'p' }))).toBe(true);
    expect(liveFilter('tasks')(event('release.status'))).toBe(true);
    expect(liveFilter('approvals')(event('deployment.status'))).toBe(true);
  });

  it('words production release approvals (§10.7)', () => {
    const before = { items: [{ id: 'a', project: 'Beacon', status: 'pending', kind: 'production_release', task: 'v0.1.0-rc.2' }] };
    expect(describeApprovalChanges({ items: [] }, before)).toBe('New production release waiting for a decision: v0.1.0-rc.2 of “Beacon”.');
    expect(describeApprovalChanges(before, { items: [{ ...before.items[0]!, status: 'approved' }] })).toBe('Production release v0.1.0-rc.2 approved.');
    expect(describeApprovalChanges(before, { items: [{ ...before.items[0]!, status: 'cancelled' }] })).toBe('Production release v0.1.0-rc.2 was withdrawn.');
  });
});
