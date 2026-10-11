import { describe, expect, it } from 'vitest';
import {
  describeEnvironmentChanges,
  describeEnvironmentListChanges,
  describeReleaseChanges,
  describeReleaseListChanges,
  type EnvironmentSnapshot,
  type ReleaseSnapshot,
} from './delivery-announcements';

describe('describeReleaseListChanges (Phase 6 ux §4.3)', () => {
  it('announces new candidates and status changes on the first page, two sentences at most', () => {
    const before = { newest: true, items: [{ id: 'a', tag: 'v0.1.0-rc.1', finalTag: null, project: 'Beacon', status: 'verifying' }] };
    const after = {
      newest: true,
      items: [
        { id: 'b', tag: 'v0.2.0-rc.1', finalTag: null, project: 'Lumen', status: 'building' },
        { id: 'a', tag: 'v0.1.0-rc.1', finalTag: 'v0.1.0', project: 'Beacon', status: 'released' },
      ],
    };
    expect(describeReleaseListChanges(before, after)).toBe('New release candidate: v0.2.0-rc.1 of “Lumen”. v0.1.0 of “Beacon” is in production.');
    expect(describeReleaseListChanges(before, { ...after, newest: false })).toBe('');
    const verified = { newest: true, items: [{ ...before.items[0]!, status: 'verified' }] };
    expect(describeReleaseListChanges(before, verified)).toBe('v0.1.0-rc.1 of “Beacon” is now verified.');
  });
});

describe('describeReleaseChanges (§5.12)', () => {
  const base: ReleaseSnapshot = { tag: 'v0.1.0-rc.2', finalTag: null, status: 'verifying', phase: 'smoke', approval: null, reviews: { security: null, qa: null }, inProduction: false, rolledBackTo: null };
  it('says one thing per refresh in the spec order, never moving focus', () => {
    expect(describeReleaseChanges(base, { ...base, phase: 'reviewing' })).toBe('v0.1.0-rc.2: Security and QA reviews.');
    expect(describeReleaseChanges(base, { ...base, status: 'verified', phase: 'awaiting_approval', approval: { status: 'pending', decidedBy: null } })).toBe(
      'v0.1.0-rc.2 waits for a production decision.',
    );
    expect(
      describeReleaseChanges({ ...base, approval: { status: 'pending', decidedBy: null } }, { ...base, approval: { status: 'approved', decidedBy: 'Olive' }, phase: 'deploying_production' }),
    ).toBe('Production release approved by Olive. v0.1.0-rc.2: Deploying to production.');
    expect(describeReleaseChanges({ ...base, phase: 'reviewing' }, { ...base, phase: 'awaiting_approval', reviews: { security: 'passed', qa: 'changes_requested' }, qaBlocking: 2 })).toBe(
      'v0.1.0-rc.2: Waiting for a production decision. Release reviews: security passed, QA 2 blocking.',
    );
    expect(describeReleaseChanges({ ...base, phase: 'finalizing' }, { ...base, status: 'released', phase: null, finalTag: 'v0.1.0', inProduction: true })).toBe('v0.1.0 is in production.');
    expect(describeReleaseChanges(base, { ...base, rolledBackTo: 'v0.0.9' })).toBe('Production deploy failed and rolled back to v0.0.9.');
    expect(describeReleaseChanges(base, base)).toBe('');
  });
});

describe('environment announcements (§8.3, §9.7)', () => {
  it('announces health, finished operations and the staging stop after a release on the list', () => {
    const before = {
      items: [
        { id: 'p', project: 'Beacon', name: 'production', health: 'healthy', status: 'running', last: { id: 'd1', action: 'deploy', status: 'succeeded' }, releaseStopTag: null },
        { id: 's', project: 'Beacon', name: 'staging', health: 'healthy', status: 'running', last: { id: 'd0', action: 'deploy', status: 'succeeded' }, releaseStopTag: null },
      ],
    };
    const after = {
      items: [
        { id: 'p', project: 'Beacon', name: 'production', health: 'unhealthy', status: 'running', last: { id: 'd2', action: 'rollback', status: 'succeeded' }, releaseStopTag: null },
        { id: 's', project: 'Beacon', name: 'staging', health: 'unknown', status: 'stopped', last: { id: 'd3', action: 'stop', status: 'succeeded' }, releaseStopTag: 'v0.1.0' },
      ],
    };
    expect(describeEnvironmentListChanges(before, after)).toBe('Beacon production is unhealthy. Beacon production: roll back succeeded.');
    const healthy = { items: [{ ...after.items[0]!, health: 'healthy' }, after.items[1]!] };
    expect(describeEnvironmentListChanges(after, healthy)).toBe('Beacon production is healthy again.');
    const stopOnly = { items: [before.items[0]!, after.items[1]!] };
    expect(describeEnvironmentListChanges(before, stopOnly)).toBe('Beacon staging stopped after v0.1.0 reached production.');
  });

  it('announces the current operation’s phase changes and its end on the detail page', () => {
    const running: EnvironmentSnapshot = { health: 'healthy', active: { id: 'd', action: 'rollback', tag: 'v0.0.9', status: 'running', phase: 'starting' }, last: null };
    expect(describeEnvironmentChanges(running, { ...running, active: { ...running.active!, phase: 'health' } })).toBe('Roll back v0.0.9: Health check.');
    expect(describeEnvironmentChanges(running, { health: 'healthy', active: null, last: { id: 'd', action: 'rollback', tag: 'v0.0.9', status: 'succeeded' } })).toBe('Roll back v0.0.9 succeeded.');
    expect(describeEnvironmentChanges(running, { health: 'healthy', active: null, last: { id: 'd', action: 'deploy', tag: 'v0.1.0', status: 'rolled_back' } })).toBe(
      'Deploy v0.1.0 rolled back automatically.',
    );
    expect(describeEnvironmentChanges({ ...running, active: null }, { ...running, active: null, health: 'unhealthy' })).toBe('Health: unhealthy.');
  });
});
