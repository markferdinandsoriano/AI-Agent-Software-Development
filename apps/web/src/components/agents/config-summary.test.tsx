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
  dailyCostLimitUsd: '1.00',
  createdAt: '2026-10-09T12:00:00.000Z',
  createdBy: { id: '0190a000-0000-7000-8000-0000000000bb', name: 'Ada' },
};

describe('ConfigSummary', () => {
  it('says the limits are enforced on every run', () => {
    render(<ConfigSummary config={config} />);
    expect(screen.getByText('Limits are enforced on every run. Daily cost resets at 00:00 UTC.')).toBeInTheDocument();
    expect(screen.getByText('$1.00')).toBeInTheDocument();
  });
});
