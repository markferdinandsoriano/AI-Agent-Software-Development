import { describe, expect, it } from 'vitest';
import {
  describePullRequestChanges,
  describeRepositoryChanges,
  describeRepositoryListChanges,
  type PullRequestSnapshot,
  type RepositoryListSnapshot,
  type RepositoryRowSnapshot,
  type RepositorySnapshot,
} from './announce';

const list = (newest: boolean, items: [string, string, string][]): RepositoryListSnapshot => ({
  newest,
  items: items.map(([id, project, status]) => ({ id, project, status })),
});

describe('describeRepositoryListChanges (ux §3.4)', () => {
  it('announces new repositories and ready or failed setups; counts change silently', () => {
    const before = list(true, [['a', 'Spring', 'provisioning'], ['b', 'Autumn', 'provisioning']]);
    const after = list(true, [['c', 'Winter', 'provisioning'], ['a', 'Spring', 'ready'], ['b', 'Autumn', 'failed']]);
    expect(describeRepositoryListChanges(before, after)).toBe(
      'New repository for “Winter”. Repository for “Spring” is ready. Repository for “Autumn” couldn’t be set up.',
    );
    expect(describeRepositoryListChanges(after, after)).toBe('');
  });
  it('caps at three sentences, then counts', () => {
    const after = list(true, ['1', '2', '3', '4', '5'].map((id) => [id, `P${id}`, 'provisioning'] as [string, string, string]));
    expect(describeRepositoryListChanges(list(true, []), after)).toBe(
      'New repository for “P1”. New repository for “P2”. New repository for “P3”. 2 more repositories changed.',
    );
  });
  it('says nothing on an older page', () => {
    expect(describeRepositoryListChanges(list(false, [['a', 'Spring', 'provisioning']]), list(false, [['a', 'Spring', 'ready']]))).toBe('');
  });
});

const repo = (status: string, prs: [string, number, string, string][]): RepositorySnapshot => ({
  status,
  pullRequests: prs.map(([id, number, title, prStatus]) => ({ id, number, title, status: prStatus })),
});

describe('describeRepositoryChanges (ux §4.5)', () => {
  it('announces opened PRs, then merges and closes, then the repository status; never checks or merge steps', () => {
    const before = repo('provisioning', [['a', 1, 'Build the API', 'open'], ['b', 2, 'Build the web', 'open']]);
    const after = repo('ready', [['c', 3, 'Retry the web', 'open'], ['a', 1, 'Build the API', 'merged'], ['b', 2, 'Build the web', 'closed']]);
    expect(describeRepositoryChanges(before, after)).toBe(
      'Pull request #3 opened: “Retry the web”. Pull request #1 merged. Pull request #2 closed. The repository is ready.',
    );
    expect(describeRepositoryChanges(repo('provisioning', []), repo('failed', []))).toBe('The repository couldn’t be set up.');
    expect(describeRepositoryChanges(after, after)).toBe('');
  });
  it('caps each kind at three sentences', () => {
    const ids = [1, 2, 3, 4, 5];
    const before = repo('ready', ids.map((n) => [`p${n}`, n, `T${n}`, 'open'] as [string, number, string, string]));
    const after = repo('ready', ids.map((n) => [`p${n}`, n, `T${n}`, 'merged'] as [string, number, string, string]));
    expect(describeRepositoryChanges(before, after)).toBe('Pull request #1 merged. Pull request #2 merged. Pull request #3 merged. 2 more pull requests changed.');
  });
});

const sha = (c: string) => c.repeat(40);
const pr = (overrides: Partial<PullRequestSnapshot> = {}): PullRequestSnapshot => ({ mergeState: 'checks_running', checks: [], newestAttempt: null, baseBranch: 'main', ...overrides });
const chk = (id: string, step: string, status: string, headSha = sha('a')) => ({ id, step, status, headSha });

describe('describePullRequestChanges (ux §5.8)', () => {
  it('speaks new check rows as one sentence per commit', () => {
    const before = pr({ checks: [chk('1', 'install', 'passed')] });
    const after = pr({ checks: [chk('1', 'install', 'passed'), chk('2', 'build', 'passed'), chk('3', 'test', 'failed')] });
    expect(describePullRequestChanges(before, after)).toBe('Checks on commit aaaaaaa: build passed, test failed.');
  });
  it('speaks the merge-state change, except checks running and fixing', () => {
    expect(describePullRequestChanges(pr(), pr({ mergeState: 'waiting_for_dependencies' }))).toBe('Waiting for dependencies.');
    expect(describePullRequestChanges(pr({ mergeState: 'waiting_for_merge' }), pr({ mergeState: 'rebasing' }))).toBe('Updating with main.');
    expect(describePullRequestChanges(pr({ mergeState: 'rebasing' }), pr({ mergeState: 'rerunning_checks' }))).toBe('Re-running checks.');
    expect(describePullRequestChanges(pr({ mergeState: 'rerunning_checks' }), pr({ mergeState: 'merged' }))).toBe('Pull request merged.');
    expect(describePullRequestChanges(pr(), pr({ mergeState: 'closed_conflict' }))).toBe('Pull request closed: conflicted with main.');
    expect(describePullRequestChanges(pr(), pr({ mergeState: 'rebasing', baseBranch: 'aico/shop' }))).toBe('Updating with aico/shop.');
    expect(describePullRequestChanges(pr(), pr({ mergeState: 'closed_conflict', baseBranch: null }))).toBe('Pull request closed: conflicted with the target branch.');
    expect(describePullRequestChanges(pr(), pr({ mergeState: 'closed_cancelled' }))).toBe('Pull request closed: project cancelled.');
    expect(describePullRequestChanges(pr(), pr({ mergeState: 'closed' }))).toBe('Pull request closed.');
    expect(describePullRequestChanges(pr({ mergeState: 'checks_running' }), pr({ mergeState: 'fixing' }))).toBe('');
  });
  it('announces a newer attempt, and caps one message at two sentences', () => {
    expect(describePullRequestChanges(pr({ mergeState: 'closed_conflict' }), pr({ mergeState: 'closed_conflict', newestAttempt: 7 }))).toBe(
      'The task opened a new pull request, #7.',
    );
    const before = pr({ checks: [] });
    const after = pr({ checks: [chk('1', 'install', 'error', sha('b'))], mergeState: 'closed_failed', newestAttempt: 8 });
    expect(describePullRequestChanges(before, after)).toBe('Checks on commit bbbbbbb: install couldn’t run. Pull request closed: run failed.');
  });
});

describe('describePullRequestChanges: the quality gate (Phase 5 ux §3.6)', () => {
  const gate = (overrides: Partial<PullRequestSnapshot> = {}) => pr({ reviews: [], blockingOpen: 0, remediationRounds: 0, maxRounds: 2, acceptedBy: null, ...overrides });
  const rev = (id: string, kind: string, round: number, verdict: string, blocking = 0) => ({ id, kind, round, verdict, blocking });

  it('puts the decision first', () => {
    expect(describePullRequestChanges(gate({ mergeState: 'reviewing' }), gate({ mergeState: 'awaiting_decision', blockingOpen: 3 }))).toBe(
      'Waiting for an owner or admin decision: 3 blocking defects.',
    );
    expect(describePullRequestChanges(gate({ mergeState: 'awaiting_decision' }), gate({ mergeState: 'rebasing', acceptedBy: 'Olive' }))).toBe(
      'Quality gate accepted by Olive. Updating with main.',
    );
    expect(describePullRequestChanges(gate({ mergeState: 'awaiting_decision' }), gate({ mergeState: 'closed_gate_rejected', rejectedBy: 'Olive' }))).toBe(
      'Quality gate rejected by Olive. Pull request closed.',
    );
  });

  it('speaks a finished round of reviews in one sentence, then a fix round', () => {
    const before = gate({ mergeState: 'reviewing' });
    const after = gate({ mergeState: 'remediating', remediationRounds: 1, reviews: [rev('s', 'security', 0, 'changes_requested', 2), rev('q', 'qa', 0, 'passed')] });
    expect(describePullRequestChanges(before, after)).toBe('Reviews, first review: security requested changes (2 blocking), QA passed. Fix round 1 of 2 started.');
    expect(describePullRequestChanges(gate(), gate({ reviews: [rev('s2', 'security', 1, 'passed')] }))).toBe('Security review, round 1: passed.');
    expect(describePullRequestChanges(gate(), gate({ reviews: [rev('q2', 'qa', 1, 'changes_requested', 1)] }))).toBe('QA review, round 1: changes requested, 1 blocking.');
  });
});

describe('GitHub repository announcements (GitHub ux §3.6, §6.7)', () => {
  const row = (overrides: Partial<RepositoryRowSnapshot> = {}): RepositoryRowSnapshot => ({
    id: 'r1',
    project: 'Shop',
    status: 'provisioning',
    name: 'shop',
    origin: 'linked',
    targetBranch: 'aico/shop',
    pendingTargetBranch: null,
    failureDetail: null,
    incompatibleReason: null,
    githubOwner: 'acme',
    retargetFailureDetail: null,
    ...overrides,
  });
  const list = (...items: RepositoryRowSnapshot[]) => ({ newest: true, items });

  it('announces a new link, its check result and a finished switch on the list', () => {
    expect(describeRepositoryListChanges(list(), list(row()))).toBe('shop linked to “Shop”. Checking it now.');
    expect(describeRepositoryListChanges(list(row()), list(row({ status: 'ready' })))).toBe('shop for “Shop” is ready.');
    expect(describeRepositoryListChanges(list(row()), list(row({ status: 'failed', failureDetail: 'link_incompatible', incompatibleReason: 'no_lockfile' })))).toBe(
      'shop for “Shop” didn’t pass its check: no package-lock.json.',
    );
    const switching = row({ status: 'provisioning', pendingTargetBranch: 'feature/x' });
    expect(describeRepositoryListChanges(list(switching), list(row({ status: 'ready', targetBranch: 'feature/x' })))).toBe('shop: agents now work against feature/x.');
    expect(describeRepositoryListChanges(list(switching), list(row({ status: 'ready', retargetFailureDetail: 'provider_refused' })))).toBe('shop: the target branch stayed aico/shop.');
  });

  it('announces the check and the switch first on the repository page', () => {
    const base = { status: 'provisioning', pullRequests: [], name: 'shop', origin: 'linked', targetBranch: 'aico/shop', githubOwner: 'acme' };
    expect(describeRepositoryChanges(base, { ...base, status: 'ready' })).toBe('shop passed its check. Agents work against aico/shop.');
    expect(describeRepositoryChanges(base, { ...base, status: 'failed', failureDetail: 'target_branch_missing' })).toBe('shop didn’t pass its check: aico/shop no longer exists on GitHub.');
    const switching = { ...base, pendingTargetBranch: 'feature/x' };
    expect(describeRepositoryChanges(switching, { ...base, status: 'ready', targetBranch: 'feature/x' })).toBe('Agents now work against feature/x.');
    expect(describeRepositoryChanges(switching, { ...base, status: 'ready', retargetFailureDetail: 'target_branch_busy' })).toBe(
      'The target branch stayed aico/shop: an agent pull request opened before the switch, so it was cancelled to keep that pull request’s base.',
    );
  });
});

