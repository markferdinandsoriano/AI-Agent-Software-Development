import { describe, expect, it } from 'vitest';
import { ba } from '../../../test/project-fixtures';
import { retryView } from './retry';

const failed = { status: 'failed' as const, blockedReason: null, assignee: ba };

describe('retryView', () => {
  it('offers Retry for failed tasks and the three retryable blocked reasons', () => {
    expect(retryView(failed, 'failed', true)).toEqual({ kind: 'button' });
    for (const reason of ['budget_exceeded', 'org_budget_exceeded', 'agent_unavailable'] as const) {
      expect(retryView({ status: 'blocked', blockedReason: reason, assignee: ba }, 'active', true)).toEqual({ kind: 'button' });
    }
    expect(retryView(failed, 'paused', true)).toEqual({ kind: 'button' });
  });
  it('offers nothing for other blocks, cancelled tasks or cancelled projects', () => {
    expect(retryView({ status: 'blocked', blockedReason: 'no_eligible_agent', assignee: null }, 'failed', true)).toEqual({ kind: 'none' });
    expect(retryView({ status: 'cancelled', blockedReason: 'plan_rejected', assignee: ba }, 'completed', true)).toEqual({ kind: 'none' });
    expect(retryView(failed, 'cancelling', true)).toEqual({ kind: 'none' });
    expect(retryView(failed, 'cancelled', false)).toEqual({ kind: 'none' });
  });
  it('explains instead of offering Retry when the agent cannot run, and tells viewers who can', () => {
    expect(retryView({ ...failed, assignee: { ...ba, enabled: false } }, 'failed', true)).toEqual({ kind: 'reenable', agentId: ba.id, agentName: ba.name });
    expect(retryView({ ...failed, assignee: { ...ba, suspended: true } }, 'failed', true)).toMatchObject({ kind: 'reenable' });
    expect(retryView({ ...failed, assignee: { ...ba, archived: true } }, 'failed', true)).toEqual({ kind: 'archived', agentName: ba.name });
    expect(retryView(failed, 'failed', false)).toEqual({ kind: 'viewer' });
  });
});
