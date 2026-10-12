import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { mcpConnection } from '../../../test/mcp-fixtures';
import { ConnectionTable } from './connection-table';
import { McpEmptyState } from './mcp-empty-state';
import { ConnectionStatusBadge } from './parts';

vi.mock('@/lib/actions/integrations', () => ({ addMcpServerAction: vi.fn(async () => ({ status: 'idle' })) }));

describe('ConnectionStatusBadge', () => {
  it.each([
    ['connecting', 'Connecting…'],
    ['connected', 'Connected'],
    ['pending_auth', 'Waiting for sign-in'],
    ['error', 'Connection failed'],
    ['disabled', 'Disabled'],
  ])('shows %s as a word, not only a colour', (status, word) => {
    render(<ConnectionStatusBadge status={status} />);
    expect(screen.getByText(word)).toBeInTheDocument();
  });
});

describe('ConnectionTable', () => {
  it('names each server with its only link and its host, ordered by name', () => {
    const linear = mcpConnection({ name: 'Linear', host: 'mcp.linear.app', boardProvider: 'linear' });
    const clickup = mcpConnection({ name: 'ClickUp' });
    render(<ConnectionTable connections={[linear, clickup]} />);
    const table = screen.getByRole('region', { name: 'MCP servers' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows.map((row) => within(row).getByRole('rowheader').querySelector('a')?.textContent)).toEqual(['ClickUp', 'Linear']);
    expect(within(rows[0]!).getAllByRole('link')).toHaveLength(1);
    expect(within(rows[0]!).getByRole('link', { name: 'ClickUp' })).toHaveAttribute('href', `/mcp/${clickup.id}`);
    expect(within(rows[1]!).getAllByText('mcp.linear.app').length).toBeGreaterThan(0);
  });

  it('explains a failure in one line and where a pending sign-in continues', () => {
    const failed = mcpConnection({ name: 'A', status: 'error', statusCode: 'unreachable', statusDetail: 'The server could not be reached.' });
    const waiting = mcpConnection({ name: 'B', status: 'pending_auth', authType: 'oauth' });
    const theirs = mcpConnection({ name: 'C', status: 'pending_auth', authType: 'oauth' });
    render(<ConnectionTable connections={[failed, waiting, theirs]} initiatorOf={(id) => id === waiting.id} />);
    expect(screen.getByText('The server at mcp.clickup.com didn’t answer.')).toBeInTheDocument();
    expect(screen.getByText('Continue on the server page')).toBeInTheDocument();
    expect(screen.getByText('Sign-in not finished')).toBeInTheDocument();
  });

  it('shows a dash for tools and "Not yet" before the first check', () => {
    render(<ConnectionTable connections={[mcpConnection({ lastCheckedAt: null, toolCount: 0, status: 'connecting' })]} />);
    expect(screen.getByText('—')).toBeInTheDocument();
    expect(screen.getByText('Not yet')).toBeInTheDocument();
  });
});

describe('McpEmptyState', () => {
  it('offers the four presets and another server to owners and admins, naming what each adds', async () => {
    const user = userEvent.setup();
    render(<McpEmptyState manage canAdd />);
    expect(screen.getByRole('heading', { name: 'No MCP servers yet' })).toBeInTheDocument();
    for (const name of ['Add a ClickUp server', 'Add a Linear server', 'Add an Atlassian (Jira) server', 'Add a GitHub Issues server', 'Add another server']) {
      expect(screen.getByRole('button', { name })).toBeInTheDocument();
    }
    expect(screen.getByRole('button', { name: 'Add a Linear server' })).toHaveTextContent('Linear — import not yet supported');
    expect(screen.getByRole('button', { name: 'Add a ClickUp server' })).toHaveTextContent(/^ClickUp$/);
    await user.click(screen.getByRole('button', { name: 'Add a ClickUp server' }));
    const dialog = screen.getByRole('dialog', { name: 'Add an MCP server' });
    expect(within(dialog).getByRole('radio', { name: 'ClickUp' })).toBeChecked();
    expect(within(dialog).getByRole('radio', { name: 'ClickUp' })).toHaveFocus();
  });

  it('lists the presets as text for viewers, with who can add one', () => {
    render(<McpEmptyState manage={false} canAdd />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('Atlassian (Jira)')).toBeInTheDocument();
    expect(screen.getByText('Owners and admins can add one.')).toBeInTheDocument();
  });
});
