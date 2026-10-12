import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentConfigVersion } from '@aico/shared';
import { ConfigSummary } from './config-summary';

const config: AgentConfigVersion = {
  id: '0190a000-0000-7000-8000-000000000001',
  agentId: '0190a000-0000-7000-8000-0000000000aa',
  version: 1,
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  systemInstructions: 'Plan.',
  capabilities: [],
  skills: [],
  maxTokensPerRun: 5000,
  createdAt: '2026-10-09T12:00:00.000Z',
  createdBy: { id: '0190a000-0000-7000-8000-0000000000bb', name: 'Ada' },
};

describe('ConfigSummary', () => {
  it('shows the provider before the model, the token limit and its footnote, and no dollar limit (Phase 7 ux §8.3)', () => {
    const { container, rerender } = render(<ConfigSummary config={config} />);
    expect(screen.getAllByRole('term').slice(0, 3).map((term) => term.textContent)).toEqual(['Provider', 'Model', 'Max tokens per run']);
    expect(screen.getByText('Claude')).toBeInTheDocument();
    expect(screen.getByText('5,000')).toBeInTheDocument();
    expect(screen.getByText('The token limit is checked after every model call.')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/Daily cost|\$/);
    rerender(<ConfigSummary config={{ ...config, provider: 'openai', model: 'gpt-5.6-terra' }} />);
    expect(screen.getByText('OpenAI Codex')).toBeInTheDocument();
    expect(screen.getByText('GPT-5.6-Terra')).toBeInTheDocument();
  });
});
