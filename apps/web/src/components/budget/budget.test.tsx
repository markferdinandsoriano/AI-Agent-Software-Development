import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { AgentBudget, UsageResponse } from '@aico/shared';
import { AgentsAtRisk } from './agents-at-risk';
import { BreakdownTable } from './breakdown-table';
import { LimitMeter } from './limit-meter';
import { LimitsForm } from './limits-form';

vi.mock('@/lib/actions/organization-settings', () => ({ updateLimitsAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const limits = (overrides: Partial<UsageResponse['limits']> = {}): UsageResponse['limits'] => ({
  organizationDailyLimitUsd: '10.00',
  organizationSpentTodayUsd: '3.120000',
  organizationState: 'ok',
  requirePlanApproval: true,
  agents: [],
  ...overrides,
});
const agent = (overrides: Partial<AgentBudget>): AgentBudget => ({
  agentId: '0190a000-0000-7000-8000-000000000001',
  name: 'Bea',
  role: 'BUSINESS_ANALYST',
  limitUsd: '1.00',
  limitSource: 'agent',
  spentTodayUsd: '0.850000',
  state: 'near',
  ...overrides,
});
const zero = { costUsd: '0.000000', inputTokens: 0, outputTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0, runCount: 0 };

describe('LimitMeter', () => {
  it('states spend as text first, with an exact percentage and a decorative bar', () => {
    const { container } = render(<LimitMeter limits={limits()} owner />);
    expect(container).toHaveTextContent('$3.120000 of $10.00 spent today (31%).');
    expect(container.querySelector('[aria-hidden="true"] > div')).toHaveStyle({ width: '31%' });
    expect(screen.queryByText('Near the limit')).not.toBeInTheDocument();
  });
  it('marks near and over, shows the truthful percentage and caps the bar', () => {
    const { container, rerender } = render(<LimitMeter limits={limits({ organizationSpentTodayUsd: '8.000000', organizationState: 'near' })} owner />);
    expect(screen.getByText('Near the limit')).toBeInTheDocument();
    rerender(<LimitMeter limits={limits({ organizationSpentTodayUsd: '10.400000', organizationState: 'over' })} owner={false} />);
    expect(container).toHaveTextContent('(104%)');
    expect(screen.getByText('Limit reached')).toBeInTheDocument();
    expect(container.querySelector('[aria-hidden="true"] > div')).toHaveStyle({ width: '100%' });
    expect(screen.getByRole('note')).toHaveTextContent('No new run starts anywhere in the organization until 00:00 UTC.');
    expect(screen.getByRole('note')).toHaveTextContent('The owner can raise the limit.');
  });
  it('explains the absence of a limit without a bar', () => {
    const { container } = render(<LimitMeter limits={limits({ organizationDailyLimitUsd: null, organizationSpentTodayUsd: '0.000000' })} owner />);
    expect(container).toHaveTextContent('$0.000000 spent today. No organization limit is set; each agent’s own daily limit still applies.');
    expect(container.querySelector('[aria-hidden="true"]')).toBeNull();
  });
});

describe('AgentsAtRisk', () => {
  it('lists over, then suspended, then near, with the worker default noted', () => {
    render(
      <AgentsAtRisk
        manage={false}
        agents={[
          agent({ agentId: '0190a000-0000-7000-8000-000000000001', name: 'Near one' }),
          agent({ agentId: '0190a000-0000-7000-8000-000000000002', name: 'Over one', state: 'over', spentTodayUsd: '1.200000' }),
          agent({ agentId: '0190a000-0000-7000-8000-000000000003', name: 'Paused one', state: 'suspended', limitSource: 'worker_default', limitUsd: '5.00' }),
          agent({ agentId: '0190a000-0000-7000-8000-000000000004', name: 'Fine', state: 'ok' }),
        ]}
      />,
    );
    const items = screen.getAllByRole('listitem');
    expect(items.map((item) => within(item).getByRole('link').textContent)).toEqual(['Over one', 'Paused one', 'Near one']);
    expect(items[0]).toHaveTextContent('$1.200000 of $1.00 today (120%)');
    expect(items[1]).toHaveTextContent('Suspended by a budget limit');
    expect(items[1]).toHaveTextContent('(worker default limit)');
    expect(items[1]).toHaveTextContent('An owner or admin can re-enable it.');
  });
  it('says when no agent is near its limit', () => {
    render(<AgentsAtRisk manage agents={[agent({ state: 'ok' })]} />);
    expect(screen.getByText('No agent is near its daily limit.')).toBeInTheDocument();
  });
});

describe('BreakdownTable', () => {
  it('sorts by cost then name and footers the page total', () => {
    const rows = [
      { ...zero, key: 'a', name: 'Beta', costUsd: '0.100000', runCount: 1 },
      { ...zero, key: 'b', name: 'Alpha', costUsd: '0.100000', runCount: 1 },
      { ...zero, key: 'c', name: 'Gamma', costUsd: '1.000000', runCount: 2 },
    ];
    render(<BreakdownTable noun="project" rangeLabel="today (UTC)" rows={rows} totals={{ ...zero, costUsd: '1.200000', runCount: 4 }} />);
    const table = screen.getByRole('table', { name: 'Spend by project, today (UTC)' });
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.textContent)).toEqual(['Gamma', 'Alpha', 'Beta', 'Total']);
    expect(within(table).getAllByRole('row').at(-1)).toHaveTextContent('Total400$1.200000');
  });
  it('marks archived agents', () => {
    render(
      <BreakdownTable noun="agent" rangeLabel="today" rows={[{ ...zero, key: 'a', name: 'Old Bea', href: '/organization/agents/a', archived: true }]} totals={zero} />,
    );
    expect(screen.getByRole('rowheader', { name: /Old Bea/ })).toHaveTextContent('Old BeaArchived');
  });
  it('replaces an empty table with one line', () => {
    render(<BreakdownTable noun="model" rangeLabel="today" rows={[]} totals={zero} />);
    expect(screen.getByText('No spend in this period.')).toBeInTheDocument();
  });
});

describe('LimitsForm', () => {
  it('warns when the amount is at or below today’s spend, and when approval is switched off', async () => {
    const user = userEvent.setup();
    render(<LimitsForm limitUsd="10.00" requirePlanApproval spentTodayUsd="3.120000" />);
    const input = screen.getByLabelText('Organization daily cost limit (USD)');
    expect(input).toHaveValue('10.00');
    expect(input).toHaveAttribute('inputmode', 'decimal');
    await user.clear(input);
    await user.type(input, '3.12');
    expect(screen.getByText(/^Today’s spend \(\$3\.120000\) is already at or above this amount\./)).toBeInTheDocument();
    await user.type(input, '1');
    expect(screen.queryByText(/already at or above/)).not.toBeInTheDocument();
    const toggle = screen.getByRole('switch', { name: 'Require approval before delegated tasks run' });
    expect(toggle).toBeChecked();
    expect(screen.queryByText(/each one is a paid run/)).not.toBeInTheDocument();
    await user.click(toggle);
    expect(screen.getByText('Delegated tasks will start as soon as the CEO plans them, and each one is a paid run.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});
