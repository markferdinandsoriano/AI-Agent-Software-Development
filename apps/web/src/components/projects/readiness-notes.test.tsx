import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Agent } from '@aico/shared';
import { ReadinessNotes } from './readiness-notes';

const at = '2026-10-09T00:00:00.000Z';
let n = 0;
function agent(role: Agent['role'], overrides: Partial<Agent> = {}, dailyCostLimitUsd: string | null = null): Agent {
  const id = `0190a000-0000-7000-8000-${(++n).toString().padStart(12, '0')}`;
  return {
    id,
    name: role === 'CEO' ? 'Chief Executive' : 'Bea Analyst',
    role,
    enabled: true,
    archivedAt: null,
    suspendedAt: null,
    suspendedReason: null,
    department: { id, name: 'Exec' },
    currentConfig: {
      id,
      agentId: id,
      version: 1,
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      systemInstructions: 'x',
      capabilities: [],
      maxTokensPerRun: null,
      dailyCostLimitUsd,
      createdAt: at,
      createdBy: { id, name: 'U' },
    },
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

describe('ReadinessNotes', () => {
  it('warns when no CEO can take the brief (none, disabled or suspended)', () => {
    const { rerender } = render(<ReadinessNotes agents={[agent('BUSINESS_ANALYST')]} />);
    expect(screen.getByText('No CEO agent can take this brief')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Register agent' })).toHaveAttribute('href', '/organization/agents/new');
    rerender(<ReadinessNotes agents={[agent('CEO', { enabled: false, suspendedAt: at, suspendedReason: 'daily_cost_limit' }), agent('BUSINESS_ANALYST')]} />);
    expect(screen.getByText('No CEO agent can take this brief')).toBeInTheDocument();
  });

  it('notes a missing Business Analyst', () => {
    render(<ReadinessNotes agents={[agent('CEO'), agent('BUSINESS_ANALYST', { enabled: false })]} />);
    expect(screen.getByText('No Business Analyst agent is available')).toBeInTheDocument();
    expect(screen.getByText(/tasks for a Business Analyst will be blocked/)).toBeInTheDocument();
  });

  it('names the CEO and its daily limit when ready', () => {
    const { rerender } = render(<ReadinessNotes agents={[agent('CEO', {}, '1.00'), agent('BUSINESS_ANALYST')]} />);
    expect(screen.getByText('Chief Executive (CEO) will receive this brief. Daily cost limit: $1.00.')).toBeInTheDocument();
    rerender(<ReadinessNotes agents={[agent('CEO'), agent('BUSINESS_ANALYST')]} />);
    expect(
      screen.getByText('Chief Executive (CEO) will receive this brief. No daily cost limit set; the worker’s default daily limit applies.'),
    ).toBeInTheDocument();
  });

  it('shows nothing when the agents could not be loaded', () => {
    const { container } = render(<ReadinessNotes agents={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
