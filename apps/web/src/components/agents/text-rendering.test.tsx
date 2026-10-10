import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentConfigVersion } from '@aico/shared';
import { ConfigSummary } from './config-summary';
import { VersionHistory } from './version-history';

const script = '<script>alert(1)</script>';
const img = '<img src=x onerror=alert(1)>';
const base: AgentConfigVersion = {
  id: '0190a000-0000-7000-8000-000000000001',
  agentId: '0190a000-0000-7000-8000-0000000000aa',
  version: 1,
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'plain',
  capabilities: [],
  maxTokensPerRun: null,
  dailyCostLimitUsd: null,
  createdAt: '2026-10-09T12:00:00.000Z',
  createdBy: { id: '0190a000-0000-7000-8000-0000000000bb', name: 'Ada' },
};

describe('user text is rendered as text', () => {
  it('ConfigSummary', () => {
    const { container } = render(<ConfigSummary config={{ ...base, systemInstructions: script, capabilities: [img] }} />);
    expect(container.querySelector('script, img')).toBeNull();
    expect(screen.getByRole('region', { name: 'System instructions' })).toHaveTextContent(script);
    expect(screen.getByText(img)).toBeInTheDocument();
  });

  it('VersionHistory diff values and author names', () => {
    const next = { ...base, id: '0190a000-0000-7000-8000-000000000002', version: 2, systemInstructions: script, capabilities: [img], createdBy: { ...base.createdBy, name: script } };
    const { container } = render(<VersionHistory versions={[next, base]} />);
    expect(container.querySelector('script, img')).toBeNull();
    expect(screen.getByRole('cell', { name: script })).toBeInTheDocument();
    expect(screen.getByRole('cell', { name: img })).toBeInTheDocument();
    expect(screen.getAllByRole('listitem')[0]).toHaveTextContent(script);
  });
});
