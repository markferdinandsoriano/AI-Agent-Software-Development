import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { UsageSubscriptionsResponse } from '@aico/shared';
import { AgentExecutionPanel } from './agent-execution-panel';

const NOW = '2026-10-11T13:00:00.000Z';
const subscriptions: UsageSubscriptionsResponse = {
  now: NOW,
  providers: [
    {
      provider: 'anthropic',
      windows: {
        five_hour: { window: 'five_hour', utilization: 0.42, resetsAt: '2026-10-11T14:00:00.000Z', limited: false, limitType: null, status: 'allowed', source: 'event', observedAt: NOW },
        seven_day: { window: 'seven_day', utilization: 0.18, resetsAt: '2026-10-13T09:00:00.000Z', limited: false, limitType: null, status: 'allowed', source: 'event', observedAt: NOW },
      },
      status: 'allowed',
      observedAt: NOW,
      exhaustedUntil: null,
      cliVersion: '2.1.296',
    },
    { provider: 'openai', windows: null, status: null, observedAt: null, exhaustedUntil: null, cliVersion: null },
  ],
};

describe('AgentExecutionPanel (Phase 7 ux §6)', () => {
  it('shows runs today, one line per subscription and the waiting decisions, with links and no money', () => {
    const { container } = render(<AgentExecutionPanel runsToday={1234} subscriptions={subscriptions} pendingApprovals={2} />);
    expect(screen.getByRole('heading', { name: 'Agent execution' })).toBeInTheDocument();
    expect(screen.getByText('1,234 started (UTC)')).toBeInTheDocument();
    expect(screen.getByText('Claude: 5-hour 42% · weekly 18%')).toBeInTheDocument();
    expect(screen.getByText('Codex: no data yet')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Usage' })).toHaveAttribute('href', '/usage');
    expect(screen.getByRole('link', { name: 'Approvals' })).toHaveAttribute('href', '/approvals');
    expect(screen.getByRole('link', { name: 'Agent Activity' })).toHaveAttribute('href', '/activity');
    expect(container).not.toHaveTextContent(/\$|spent|limit\b/i);
  });

  it('hides subscriptions from a Viewer, and says so when a figure can’t be read', () => {
    const { rerender } = render(<AgentExecutionPanel runsToday={null} pendingApprovals={null} />);
    expect(screen.queryByText('AI subscriptions')).not.toBeInTheDocument();
    expect(screen.getAllByText('Not available right now.')).toHaveLength(2);
    rerender(<AgentExecutionPanel runsToday={0} subscriptions={null} pendingApprovals={0} />);
    expect(screen.getByText('AI subscriptions')).toBeInTheDocument();
    expect(screen.getByText('0 started (UTC)')).toBeInTheDocument();
    expect(screen.getAllByText('Not available right now.')).toHaveLength(1);
    rerender(<AgentExecutionPanel runsToday={0} subscriptions={{ now: NOW, providers: [] }} pendingApprovals={0} />);
    expect(screen.getByText('No agents yet')).toBeInTheDocument();
  });
});
