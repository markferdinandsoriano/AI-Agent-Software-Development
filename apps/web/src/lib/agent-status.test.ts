import { describe, expect, it } from 'vitest';
import { agentStatusBadge, suspensionReasonText } from './agent-status';

describe('agentStatusBadge', () => {
  it('shows Archived over everything else', () => {
    expect(agentStatusBadge({ enabled: false, archived: true, suspended: true })).toEqual({ label: 'Archived', variant: 'neutral' });
  });
  it('shows Suspended instead of Disabled, never both', () => {
    expect(agentStatusBadge({ enabled: false, archived: false, suspended: true })).toEqual({ label: 'Suspended', variant: 'warning' });
  });
  it('shows Enabled and Disabled otherwise', () => {
    expect(agentStatusBadge({ enabled: true, archived: false, suspended: false })).toEqual({ label: 'Enabled', variant: 'success' });
    expect(agentStatusBadge({ enabled: false, archived: false, suspended: false })).toEqual({ label: 'Disabled', variant: 'neutral' });
  });
});

describe('suspensionReasonText', () => {
  it('explains each known reason and falls back for others', () => {
    expect(suspensionReasonText('max_tokens_per_run')).toBe('It went over its tokens-per-run limit');
    // Phase 7 ux §8.4: the removed daily cost limit and unknown values read neutrally.
    expect(suspensionReasonText('daily_cost_limit')).toBe('It was suspended');
    expect(suspensionReasonText(null)).toBe('It was suspended');
  });
});
