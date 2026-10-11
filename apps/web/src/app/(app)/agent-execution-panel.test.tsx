import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { AgentExecutionPanel } from './agent-execution-panel';

describe('AgentExecutionPanel', () => {
  it('shows today’s spend against the limit and the waiting plans, with links', () => {
    render(<AgentExecutionPanel spend={{ spentTodayUsd: '3.120000', limitUsd: '10.00' }} pendingApprovals={2} />);
    expect(screen.getByRole('heading', { name: 'Agent execution' })).toBeInTheDocument();
    expect(screen.getByText('$3.120000 of $10.00 organization limit')).toBeInTheDocument();
    expect(screen.getByText('2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Budget and Usage' })).toHaveAttribute('href', '/budget');
    expect(screen.getByRole('link', { name: 'Approvals' })).toHaveAttribute('href', '/approvals');
    expect(screen.getByRole('link', { name: 'Agent Activity' })).toHaveAttribute('href', '/activity');
    expect(screen.queryByText(/not yet active/i)).not.toBeInTheDocument();
  });
  it('says so when a figure can’t be read, and when there is no limit', () => {
    const { rerender } = render(<AgentExecutionPanel spend={null} pendingApprovals={null} />);
    expect(screen.getAllByText('Not available right now.')).toHaveLength(2);
    expect(screen.getByRole('link', { name: 'Approvals' })).toBeInTheDocument();
    rerender(<AgentExecutionPanel spend={{ spentTodayUsd: '0.000000', limitUsd: null }} pendingApprovals={0} />);
    expect(screen.getByText('$0.000000 · no organization limit')).toBeInTheDocument();
  });
});
