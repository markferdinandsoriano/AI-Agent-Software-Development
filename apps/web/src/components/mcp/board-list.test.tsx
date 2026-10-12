import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { syncBoardAction } from '@/lib/actions/integrations';
import { externalBoard, mcpDetail } from '../../../test/mcp-fixtures';
import { BoardList } from './board-list';

vi.mock('@/lib/actions/integrations', () => ({ syncBoardAction: vi.fn() }));

beforeEach(() => vi.mocked(syncBoardAction).mockReset());

describe('BoardList', () => {
  it('explains a tools-only server, with where an admin changes the type', () => {
    const { rerender } = render(<BoardList connection={mcpDetail({ boardProvider: 'none' })} boards={[]} manage />);
    expect(screen.getByText(/This server isn’t a task board this platform can import from.*More → Change board type\./)).toBeInTheDocument();
    rerender(<BoardList connection={mcpDetail({ boardProvider: 'none' })} boards={[]} manage={false} />);
    expect(screen.queryByText(/More → Change board type/)).not.toBeInTheDocument();
  });

  it('says import is not supported yet for providers without a recorded adapter', () => {
    render(<BoardList connection={mcpDetail({ boardProvider: 'linear', name: 'Linear' })} boards={[externalBoard()]} manage />);
    expect(screen.getByText('Import from Linear isn’t supported yet, so its boards aren’t read.')).toBeInTheDocument();
    expect(screen.queryByRole('table')).not.toBeInTheDocument();
  });

  it('waits for discovery, then says when the provider returned none', () => {
    const { rerender } = render(<BoardList connection={mcpDetail({ status: 'connecting', name: 'ClickUp' })} boards={[]} manage />);
    expect(screen.getByText('Looking for boards on ClickUp… This page updates when they’re found.')).toBeInTheDocument();
    rerender(<BoardList connection={mcpDetail({ status: 'connected' })} boards={[]} manage />);
    expect(screen.getByText(/ClickUp returned no boards this account can see\./)).toBeInTheDocument();
  });

  it('lists boards with external text, an https link, counts, and import and refresh actions', () => {
    const connection = mcpDetail();
    const board = externalBoard({ name: 'Sprint <b>12</b>', itemCount: 1234 });
    const plain = externalBoard({ name: 'Backlog', url: 'http://not-https.example', syncStatus: 'partial', syncDetail: '3 entries skipped' });
    render(<BoardList connection={connection} boards={[board, plain]} manage />);
    const table = screen.getByRole('region', { name: `Boards on ${connection.name}` });
    expect(within(table).getByText('Sprint <b>12</b>')).toBeInTheDocument();
    const open = within(table).getByRole('link', { name: 'Open Sprint <b>12</b> in ClickUp (opens in a new tab)' });
    expect(open).toHaveAttribute('target', '_blank');
    expect(open).toHaveAttribute('rel', 'noopener noreferrer');
    // Icon-only: a 24 px target at least (SC 2.5.8).
    expect(open).toHaveClass('min-h-6', 'min-w-6');
    expect(within(table).queryByRole('link', { name: /Open Backlog/ })).not.toBeInTheDocument();
    expect(within(table).getByText('1,234')).toBeInTheDocument();
    expect(within(table).getByText(/with gaps: 3 tasks couldn’t be read and are missing\./)).toBeInTheDocument();
    const imports = within(table).getAllByRole('link', { name: 'Import tasks from Backlog' });
    expect(imports[0]).toHaveAttribute('href', `/tasks/import?connection=${connection.id}&board=${plain.id}&step=2&from=mcp`);
    expect(within(table).getAllByRole('button', { name: 'Refresh Backlog from ClickUp' }).length).toBeGreaterThan(0);
  });

  it('refreshes a board, says when it was already queued, and keeps focus on the button', async () => {
    const user = userEvent.setup();
    vi.mocked(syncBoardAction).mockResolvedValue({ ok: true, enqueued: false });
    const connection = mcpDetail();
    const board = externalBoard({ name: 'Backlog' });
    render(<BoardList connection={connection} boards={[board]} manage />);
    const [button] = screen.getAllByRole('button', { name: 'Refresh Backlog from ClickUp' });
    await user.click(button!);
    expect(syncBoardAction).toHaveBeenCalledWith(board.id, connection.id);
    await vi.waitFor(() => expect(screen.getAllByText('Already queued.').length).toBeGreaterThan(0));
    expect(button).toHaveFocus();
  });

  it('keeps import but not refresh on a disabled server, and gives viewers no actions', () => {
    const { rerender } = render(<BoardList connection={mcpDetail({ status: 'disabled' })} boards={[externalBoard({ name: 'B' })]} manage />);
    expect(screen.getAllByText('Refresh: not available while disabled.').length).toBeGreaterThan(0);
    expect(screen.getAllByRole('link', { name: 'Import tasks from B' }).length).toBeGreaterThan(0);
    rerender(<BoardList connection={mcpDetail()} boards={[externalBoard({ name: 'B' })]} manage={false} />);
    expect(screen.queryByRole('link', { name: /Import tasks/ })).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('Owners and admins import from boards.')).toBeInTheDocument();
  });
});
