import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { AgentConfigVersion } from '@aico/shared';
import { VersionHistory } from './version-history';

const version = (n: number, model: string, systemInstructions = 'Same', provider: AgentConfigVersion['provider'] = 'anthropic'): AgentConfigVersion => ({
  id: `0190a000-0000-7000-8000-00000000000${n}`,
  agentId: '0190a000-0000-7000-8000-0000000000aa',
  version: n,
  provider,
  model,
  systemInstructions,
  capabilities: [],
  skills: [],
  maxTokensPerRun: null,
  createdAt: '2026-10-09T12:00:00.000Z',
  createdBy: { id: '0190a000-0000-7000-8000-0000000000bb', name: 'Ada' },
});

describe('VersionHistory', () => {
  it('shows each version with its changes relative to the previous one', () => {
    render(<VersionHistory versions={[version(2, 'claude-opus-5-5'), version(1, 'claude-sonnet-5-5')]} />);
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]!).getByText(/Version 2/)).toBeInTheDocument();
    expect(within(items[0]!).getByText('1 change')).toBeInTheDocument();
    expect(within(items[0]!).getByRole('cell', { name: 'claude-sonnet-5-5' })).toBeInTheDocument();
    expect(within(items[0]!).getByRole('cell', { name: 'claude-opus-5-5' })).toBeInTheDocument();
    expect(within(items[1]!).getByText('Initial configuration')).toBeInTheDocument();
  });

  it('labels the diff table and uses row headers for field names', () => {
    render(<VersionHistory versions={[version(2, 'claude-opus-5-5'), version(1, 'claude-sonnet-5-5')]} />);
    expect(screen.getByRole('region', { name: 'Changes in version 2' })).toHaveAttribute('tabindex', '0');
    expect(screen.getByRole('rowheader', { name: 'Model' })).toBeInTheDocument();
  });

  it('renders user text as text, never as markup', () => {
    const { container } = render(
      <VersionHistory versions={[version(2, 'claude-opus-5-5', '<img src=x onerror=alert(1)>'), version(1, 'claude-opus-5-5')]} />,
    );
    expect(container.querySelector('img')).toBeNull();
    expect(screen.getByRole('cell', { name: '<img src=x onerror=alert(1)>' })).toBeInTheDocument();
  });

  it('words a provider change with display names (Phase 7 ux §4.3)', () => {
    render(<VersionHistory versions={[version(2, 'gpt-5.6-terra', 'Same', 'openai'), version(1, 'claude-sonnet-5-5')]} />);
    const row = screen.getByRole('rowheader', { name: 'Provider' }).closest('tr')!;
    expect(within(row).getAllByRole('cell').map((cell) => cell.textContent)).toEqual(['Claude', 'OpenAI Codex']);
  });

  it('opens only the newest version by default', () => {
    const { container } = render(<VersionHistory versions={[version(2, 'claude-opus-5-5'), version(1, 'claude-sonnet-5-5')]} />);
    const details = container.querySelectorAll('details');
    expect(details[0]).toHaveAttribute('open');
    expect(details[1]).not.toHaveAttribute('open');
  });
});
