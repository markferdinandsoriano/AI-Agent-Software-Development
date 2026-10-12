import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Agent, UsageSubscriptionsResponse } from '@aico/shared';
import { ReadinessNotes } from './readiness-notes';

const at = '2026-10-09T00:00:00.000Z';
let n = 0;
const NAMES: Partial<Record<Agent['role'], string>> = { CEO: 'Chief Executive', BUSINESS_ANALYST: 'Bea Analyst', PRODUCT_MANAGER: 'Pat Manager', ENGINEERING_LEAD: 'Eli Lead' };
function agent(role: Agent['role'], overrides: Partial<Agent> = {}, provider: Agent['currentConfig']['provider'] = 'anthropic', maxTokensPerRun: number | null = null): Agent {
  const id = `0190a000-0000-7000-8000-${(++n).toString().padStart(12, '0')}`;
  return {
    id,
    name: NAMES[role] ?? 'Someone',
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
      provider,
      model: provider === 'openai' ? 'gpt-5.6-terra' : 'claude-haiku-5-5',
      systemInstructions: 'x',
      capabilities: [],
      skills: [],
      maxTokensPerRun,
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
    rerender(<ReadinessNotes agents={[agent('CEO', { enabled: false, suspendedAt: at, suspendedReason: 'max_tokens_per_run' }), agent('BUSINESS_ANALYST')]} />);
    expect(screen.getByText('No CEO agent can take this brief')).toBeInTheDocument();
  });

  it('notes missing planning agents by role', () => {
    const { rerender } = render(<ReadinessNotes agents={[agent('CEO'), agent('BUSINESS_ANALYST'), agent('PRODUCT_MANAGER', { enabled: false })]} />);
    expect(screen.getByText('Some planning agents aren’t available')).toBeInTheDocument();
    expect(
      screen.getByText(
        'No Product Manager and Engineering Team Lead agent is available. The CEO will still plan the project, but those tasks will be blocked, the planning steps after them won’t run, and the project will fail.',
      ),
    ).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: 'Register agent' })[0]).toHaveAttribute('href', '/organization/agents/new');
    rerender(<ReadinessNotes agents={[agent('CEO'), agent('BUSINESS_ANALYST'), agent('PRODUCT_MANAGER')]} />);
    expect(
      screen.getByText(
        'No Engineering Team Lead agent is available. The CEO will still plan the project, but that task will be blocked, the planning steps after it won’t run, and the project will fail.',
      ),
    ).toBeInTheDocument();
    rerender(<ReadinessNotes agents={[agent('CEO')]} />);
    expect(screen.getByText(/^No Business Analyst, Product Manager and Engineering Team Lead agent is available\./)).toBeInTheDocument();
  });

  it('warns about small per-run token limits on planning agents, one sentence per agent', () => {
    const pmAgent = agent('PRODUCT_MANAGER', {}, 'anthropic', 20_000);
    const elAgent = agent('ENGINEERING_LEAD', {}, 'anthropic', 50_000);
    render(<ReadinessNotes agents={[agent('CEO', {}, 'anthropic', 1_000), agent('BUSINESS_ANALYST', {}, 'anthropic', 100_000), pmAgent, elAgent]} />);
    expect(screen.getByText('A token limit may stop planning')).toBeInTheDocument();
    expect(
      screen.getByText(
        'Pat Manager (Product Manager) has a per-run limit of 20,000 tokens. Planning runs read earlier documents and write long ones, and can use 35,000 tokens or more. A run over the limit is stopped, its output isn’t used, and the agent is suspended.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText(/^Eli Lead \(Engineering Team Lead\) has a per-run limit of 50,000 tokens\./)).toBeInTheDocument();
    expect(screen.queryByText(/Bea Analyst/)).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Edit Pat Manager' })).toHaveAttribute('href', `/organization/agents/${pmAgent.id}/edit`);
    expect(screen.queryByText(/will receive this brief/)).not.toBeInTheDocument();
  });

  const team = () => [agent('BUSINESS_ANALYST'), agent('PRODUCT_MANAGER'), agent('ENGINEERING_LEAD'), agent('UI_UX'), agent('FRONTEND'), agent('BACKEND'), agent('SECURITY'), agent('QA')];

  it('names the CEO when ready, with no dollar limit, and its wait when its provider is at its limit (Phase 7 ux §8.18)', () => {
    const { rerender } = render(<ReadinessNotes agents={[agent('CEO'), ...team()]} />);
    expect(screen.getByText('Chief Executive (CEO) will receive this brief.')).toBeInTheDocument();
    const subscriptions: UsageSubscriptionsResponse = {
      now: '2026-10-11T13:00:00.000Z',
      providers: [{ provider: 'anthropic', windows: { five_hour: null, seven_day: null }, status: 'rejected', observedAt: at, exhaustedUntil: '2026-10-11T14:00:00.000Z', cliVersion: null }],
    };
    rerender(<ReadinessNotes agents={[agent('CEO'), ...team()]} subscriptions={subscriptions} />);
    expect(screen.getByText('Chief Executive (CEO) will receive this brief. Claude is at its usage limit, so the CEO starts after the reset at 14:00 UTC.')).toBeInTheDocument();
    rerender(<ReadinessNotes agents={[agent('CEO', {}, 'openai'), ...team()]} subscriptions={subscriptions} />);
    expect(screen.getByText('Chief Executive (CEO) will receive this brief.')).toBeInTheDocument();
  });

  it('warns about engineering agents on Codex, after the missing-agent notes (Phase 7 ux §4.3)', () => {
    const others = [agent('BUSINESS_ANALYST'), agent('PRODUCT_MANAGER'), agent('ENGINEERING_LEAD'), agent('UI_UX'), agent('FRONTEND'), agent('SECURITY')];
    const { rerender } = render(<ReadinessNotes agents={[agent('CEO', {}, 'openai'), ...others, agent('BACKEND', { name: 'Bo' }, 'openai'), agent('QA', { name: 'Quinn' })]} />);
    expect(screen.getByText('Some engineering agents can’t work on Codex yet')).toBeInTheDocument();
    expect(
      screen.getByText('Bo (Backend Developer) runs on Codex, which can’t read or change code yet, so its tasks will fail. Move it to a Claude model before the Engineering Lead plans.'),
    ).toBeInTheDocument();
    rerender(<ReadinessNotes agents={[agent('CEO'), ...others, agent('BACKEND', { name: 'Bo' }, 'openai'), agent('QA', { name: 'Quinn' }, 'openai')]} />);
    expect(screen.getByText(/^Bo \(Backend Developer\), Quinn \(QA Engineer\) run on Codex, .* so their tasks will fail\. Move them to a Claude model/)).toBeInTheDocument();
    expect(screen.queryByText(/will receive this brief/)).not.toBeInTheDocument();
  });

  it('notes missing engineering agents after the planning note, at most two notes in all (Phase 4 ux §8.2)', () => {
    // Phase 5: Security and QA agents are engineering roles too (the test plan and the reviews need them).
    const planning = [agent('CEO'), agent('BUSINESS_ANALYST'), agent('PRODUCT_MANAGER'), agent('ENGINEERING_LEAD'), agent('SECURITY'), agent('QA')];
    const { rerender } = render(<ReadinessNotes agents={[...planning, agent('UI_UX')]} />);
    expect(screen.getByText('Some engineering agents aren’t available')).toBeInTheDocument();
    expect(
      screen.getByText(
        'No Frontend Developer and Backend Developer agent is available. Planning still runs, but the engineering tasks for those roles will be blocked and the project will fail.',
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText(/will receive this brief/)).not.toBeInTheDocument();
    rerender(<ReadinessNotes agents={[...planning, agent('UI_UX'), agent('FRONTEND', { archivedAt: at })]} />);
    expect(screen.getByText(/^No Frontend Developer and Backend Developer agent is available\./)).toBeInTheDocument();
    rerender(<ReadinessNotes agents={[...planning, agent('UI_UX'), agent('FRONTEND')]} />);
    expect(screen.getByText(/^No Backend Developer agent is available\. .*for that role will be blocked/)).toBeInTheDocument();
    rerender(<ReadinessNotes agents={[agent('CEO'), agent('BUSINESS_ANALYST', {}, 'anthropic', 1_000)]} />);
    expect(screen.getByText('Some planning agents aren’t available')).toBeInTheDocument();
    expect(screen.getByText('Some engineering agents aren’t available')).toBeInTheDocument();
    expect(screen.queryByText('A token limit may stop planning')).not.toBeInTheDocument();
  });

  it('shows nothing when the agents could not be loaded', () => {
    const { container } = render(<ReadinessNotes agents={null} />);
    expect(container).toBeEmptyDOMElement();
  });
});
