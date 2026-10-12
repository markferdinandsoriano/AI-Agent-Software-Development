import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { mcpId, mcpTool } from '../../../test/mcp-fixtures';
import { ToolList } from './tool-list';

const refresh = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh }) }));

const connectionId = mcpId();
const props = { connectionId, toolsTruncated: false, provider: 'clickup' as const, checked: true };
const fetchMock = vi.fn();

beforeEach(() => {
  refresh.mockReset();
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('ToolList', () => {
  it('labels each tool with the server’s own access declaration', () => {
    render(
      <ToolList
        {...props}
        tools={[
          mcpTool({ name: 'read_it', readOnlyHint: true }),
          mcpTool({ name: 'delete_it', readOnlyHint: false, destructiveHint: true }),
          mcpTool({ name: 'write_it', readOnlyHint: false, destructiveHint: false, title: 'Write it' }),
          mcpTool({ name: 'quiet', readOnlyHint: null, destructiveHint: null }),
        ]}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Tools (4)' })).toBeInTheDocument();
    expect(screen.getByText(/read-only and write labels are the server’s own declarations.*only used to import tasks\./)).toBeInTheDocument();
    const items = screen.getAllByRole('listitem');
    expect(within(items[0]!).getByText('Read-only')).toBeInTheDocument();
    expect(within(items[1]!).getByText('Can change or delete data')).toBeInTheDocument();
    expect(within(items[2]!).getByText('Can change data')).toBeInTheDocument();
    expect(within(items[2]!).getByText('Write it')).toBeInTheDocument();
    expect(within(items[3]!).getByText('Not declared')).toBeInTheDocument();
  });

  it('loads the input schema on first expand, once, in a named scrollable region', async () => {
    const user = userEvent.setup();
    const tool = mcpTool({ name: 'clickup_filter_tasks' });
    fetchMock.mockResolvedValue(
      new Response(JSON.stringify({ ...tool, inputSchema: { type: 'object', properties: { q: { type: 'string' } } }, discoveredAt: '2026-10-11T10:00:00.000Z' }), { status: 200 }),
    );
    render(<ToolList {...props} tools={[tool]} />);
    const disclosure = screen.getByRole('button', { name: 'Input schema' });
    expect(disclosure).toHaveAttribute('aria-expanded', 'false');
    await user.click(disclosure);
    expect(disclosure).toHaveAttribute('aria-expanded', 'true');
    expect(disclosure).toHaveFocus();
    const region = await screen.findByRole('region', { name: 'Input schema of clickup_filter_tasks' });
    expect(region).toHaveTextContent('"q"');
    expect(fetchMock).toHaveBeenCalledWith(`/api/mcp-connections/${connectionId}/tools/${tool.id}`, { cache: 'no-store' });
    await user.click(disclosure);
    await user.click(disclosure);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('offers Try again when the schema can’t load, and refreshes when the tool is gone', async () => {
    const user = userEvent.setup();
    fetchMock.mockResolvedValueOnce(new Response('{}', { status: 500 })).mockResolvedValueOnce(new Response('{}', { status: 404 }));
    render(<ToolList {...props} tools={[mcpTool()]} />);
    await user.click(screen.getByRole('button', { name: 'Input schema' }));
    expect(await screen.findByText('Couldn’t load the schema.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Try again' }));
    expect(await screen.findByText('This tool is no longer listed. The page has been refreshed.')).toBeInTheDocument();
    expect(refresh).toHaveBeenCalled();
  });

  it('finds tools past 20 and shows the first 50 until Show all, which focuses the 51st', async () => {
    const user = userEvent.setup();
    const tools = Array.from({ length: 60 }, (_, i) => mcpTool({ name: `tool_${String(i).padStart(2, '0')}`, description: i === 7 ? 'Finds the special one.' : 'Other.' }));
    render(<ToolList {...props} tools={tools} />);
    expect(screen.getAllByRole('listitem')).toHaveLength(50);
    await user.click(screen.getByRole('button', { name: 'Show all 60 tools' }));
    expect(screen.getAllByRole('listitem')).toHaveLength(60);
    await vi.waitFor(() => expect(screen.getByText('tool_50')).toHaveFocus());
    const find = screen.getByRole('searchbox', { name: 'Find a tool' });
    await user.type(find, 'special');
    expect(screen.getAllByRole('listitem')).toHaveLength(1);
    expect(screen.getByText('1 of 60 tools')).toBeInTheDocument();
    expect(find).toHaveFocus();
    await user.clear(find);
    await user.type(find, 'zzz');
    expect(screen.getByText('No tool matches “zzz”.')).toBeInTheDocument();
  });

  it('says when there are no tools yet, none at all, or more than were stored', () => {
    const { rerender } = render(<ToolList {...props} checked={false} tools={[]} />);
    expect(screen.getByText('Tools appear after the first successful check.')).toBeInTheDocument();
    rerender(<ToolList {...props} tools={[]} />);
    expect(screen.getByText('This server lists no tools.')).toBeInTheDocument();
    rerender(<ToolList {...props} toolsTruncated provider="none" tools={[mcpTool()]} />);
    expect(screen.getByText('The server lists more tools; the first 500 are stored.')).toBeInTheDocument();
    expect(screen.getByText(/Today nothing on this platform calls them\./)).toBeInTheDocument();
  });
});
