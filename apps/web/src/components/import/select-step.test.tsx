import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalItem } from '@aico/shared';
import { syncBoardAction } from '@/lib/actions/integrations';
import { autoRefreshed, readBoard, resetImportStore, setBoardNotice, writeSelection } from '@/lib/import/store';
import { createSelection } from '@/lib/import/selection';
import { externalBoard, externalItem, mcpId } from '../../../test/mcp-fixtures';
import type { ImportConnection } from './import-flow';
import { SelectStep } from './select-step';

vi.mock('@/lib/actions/integrations', () => ({ syncBoardAction: vi.fn() }));

const connection: ImportConnection = { id: mcpId(), name: 'ClickUp', provider: 'clickup', status: 'connected', authType: 'bearer', host: 'mcp.clickup.com', boardCount: 1 };
const fresh = () => new Date().toISOString();
const fetchMock = vi.fn();

function respond(pages: Record<string, { items: ExternalItem[]; nextCursor?: string | null; statuses?: string[] }>) {
  fetchMock.mockImplementation(async (url: string) => {
    const query = new URL(url, 'http://x').searchParams;
    const key = query.get('ids') ? 'ids' : (query.get('cursor') ?? query.get('q') ?? 'first');
    const page = pages[key] ?? { items: [] };
    return new Response(JSON.stringify({ items: page.items, nextCursor: page.nextCursor ?? null, statuses: page.statuses ?? ['done', 'to do'] }), { status: 200 });
  });
}

const props = (over: Partial<Parameters<typeof SelectStep>[0]> = {}) => ({
  connection,
  board: externalBoard({ name: 'Sprint 12', lastSyncedAt: fresh() }),
  onBack: vi.fn(),
  onContinue: vi.fn(),
  ...over,
});

beforeEach(() => {
  resetImportStore();
  autoRefreshed.clear();
  fetchMock.mockReset();
  vi.mocked(syncBoardAction).mockReset().mockResolvedValue({ ok: true, enqueued: true });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('SelectStep', () => {
  it('names each checkbox by the task title and key, and counts the selection in a polite region', async () => {
    const user = userEvent.setup();
    const items = [externalItem({ key: 'ENG-1', title: 'Login page' }), externalItem({ key: 'ENG-2', title: 'Logout' })];
    respond({ first: { items } });
    render(<SelectStep {...props()} />);
    const table = await screen.findByRole('table');
    expect(table.querySelector('caption')).toHaveTextContent('Tasks on Sprint 12, newest updates first. Page 1.');
    const box = screen.getByRole('checkbox', { name: 'Login page ENG-1' });
    const counter = screen.getByText('0 selected (max 50).');
    expect(counter).toHaveAttribute('role', 'status');
    expect(counter).toHaveAttribute('aria-live', 'polite');
    await user.click(box);
    expect(counter).toHaveTextContent('1 selected (max 50).');
    // Clicking the title toggles too.
    await user.click(screen.getByText('Logout'));
    expect(screen.getByRole('checkbox', { name: 'Logout ENG-2' })).toBeChecked();
    expect(counter).toHaveTextContent('2 selected (max 50).');
    expect(fetchMock.mock.calls[0]?.[0]).not.toContain('includeRemoved');
  });

  it('keeps the selection across pages', async () => {
    const user = userEvent.setup();
    const first = externalItem({ title: 'First page task' });
    const second = externalItem({ title: 'Older task' });
    respond({ first: { items: [first], nextCursor: 'c2' }, c2: { items: [second] } });
    render(<SelectStep {...props()} />);
    await user.click(await screen.findByRole('checkbox', { name: /First page task/ }));
    await user.click(screen.getByRole('button', { name: 'Older tasks' }));
    await user.click(await screen.findByRole('checkbox', { name: /Older task/ }));
    expect(screen.getByText('2 selected (max 50).')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Newest tasks' }));
    expect(await screen.findByRole('checkbox', { name: /First page task/ })).toBeChecked();
    await user.click(screen.getByText('Show selected (2)'));
    expect(screen.getByRole('button', { name: 'Remove Older task from the selection' })).toBeInTheDocument();
  });

  it('adds a page only up to the limit, then disables the rest with the reason', async () => {
    const user = userEvent.setup();
    const items = Array.from({ length: 10 }, (_, i) => externalItem({ title: `Page ${i}` }));
    const board = externalBoard({ lastSyncedAt: fresh() });
    writeSelection(board.id, createSelection(50, Array.from({ length: 45 }, () => mcpId())));
    respond({ first: { items } });
    render(<SelectStep {...props({ board })} />);
    await user.click(await screen.findByRole('checkbox', { name: 'Select all 10 on this page' }));
    expect(screen.getByText('50 selected (max 50). Added 5 of 10 on this page: the limit is 50.')).toBeInTheDocument();
    expect(screen.getByText('50 selected, the most one import takes. Clear some to choose others.')).toHaveAttribute('id', 'limit-note');
    const blocked = screen.getByRole('checkbox', { name: /Page 9/ });
    expect(blocked).toBeDisabled();
    expect(blocked).toHaveAccessibleDescription('50 selected, the most one import takes. Clear some to choose others.');
    expect(screen.getByRole('checkbox', { name: /Page 0/ })).toBeEnabled();
  });

  it('refreshes from the provider and says when it is syncing', async () => {
    const user = userEvent.setup();
    respond({ first: { items: [externalItem()] } });
    const board = externalBoard({ lastSyncedAt: fresh() });
    const { rerender } = render(<SelectStep {...props({ board })} />);
    await user.click(screen.getByRole('button', { name: 'Refresh from ClickUp' }));
    expect(syncBoardAction).toHaveBeenCalledWith(board.id, connection.id);
    rerender(<SelectStep {...props({ board: { ...board, syncStatus: 'syncing' } })} />);
    expect(screen.getByText('Syncing… The list updates when it’s done.')).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Refresh from/ })).not.toBeInTheDocument();
  });

  it('refreshes a stale board once per visit', async () => {
    respond({ first: { items: [] } });
    const board = externalBoard({ lastSyncedAt: '2026-01-01T00:00:00.000Z' });
    const { unmount } = render(<SelectStep {...props({ board })} />);
    await vi.waitFor(() => expect(syncBoardAction).toHaveBeenCalledTimes(1));
    unmount();
    render(<SelectStep {...props({ board })} />);
    await screen.findByText('No tasks on this board.');
    expect(syncBoardAction).toHaveBeenCalledTimes(1);
  });

  it('drops selected tasks a sync removed, and says so', async () => {
    const kept = externalItem({ title: 'Kept' });
    const gone = externalItem({ title: 'Gone' });
    const board = externalBoard({ lastSyncedAt: fresh(), syncStatus: 'syncing' });
    writeSelection(board.id, createSelection(50, [kept.id, gone.id]));
    respond({ first: { items: [kept] }, ids: { items: [kept, { ...gone, removed: true }] } });
    const { rerender } = render(<SelectStep {...props({ board })} />);
    await screen.findByRole('checkbox', { name: /Kept/ });
    rerender(<SelectStep {...props({ board: { ...board, syncStatus: 'ok', lastSyncedAt: new Date(Date.now() + 1000).toISOString() } })} />);
    expect(await screen.findByText('1 selected (max 50). 1 selected task was removed from ClickUp and dropped from your selection.')).toBeInTheDocument();
    expect(readBoard(board.id).ids).toEqual([kept.id]);
  });

  it('lifts the cap when a sync drops one of 50 selected across two pages, so another task can be chosen', async () => {
    const user = userEvent.setup();
    const firstPage = Array.from({ length: 25 }, (_, i) => externalItem({ title: `Newer ${i}` }));
    const spare = externalItem({ title: 'Spare task' });
    const olderPage = Array.from({ length: 25 }, (_, i) => externalItem({ title: `Older ${i}` }));
    const board = externalBoard({ lastSyncedAt: fresh(), syncStatus: 'syncing' });
    writeSelection(board.id, createSelection(50, [...firstPage, ...olderPage].map((item) => item.id)));
    const removed = olderPage[3]!;
    respond({
      first: { items: [...firstPage, spare], nextCursor: 'c2' },
      c2: { items: olderPage.filter((item) => item !== removed) },
      ids: { items: [...firstPage, ...olderPage].map((item) => (item === removed ? { ...item, removed: true } : item)) },
    });
    const { rerender } = render(<SelectStep {...props({ board })} />);
    expect(await screen.findByRole('checkbox', { name: /Spare task/ })).toBeDisabled();
    expect(screen.getByText('50 selected (max 50).')).toBeInTheDocument();

    rerender(<SelectStep {...props({ board: { ...board, syncStatus: 'ok', lastSyncedAt: new Date(Date.now() + 1000).toISOString() } })} />);
    expect(await screen.findByText('49 selected (max 50). 1 selected task was removed from ClickUp and dropped from your selection.')).toBeInTheDocument();
    expect(readBoard(board.id).ids).toHaveLength(49);
    expect(screen.queryByText('50 selected, the most one import takes. Clear some to choose others.')).not.toBeInTheDocument();
    for (const box of screen.getAllByRole('checkbox')) {
      expect(box).toBeEnabled();
      expect(box).not.toHaveAttribute('aria-describedby');
    }

    await user.click(screen.getByRole('checkbox', { name: /Spare task/ }));
    expect(screen.getByRole('checkbox', { name: /Spare task/ })).toBeChecked();
    expect(screen.getByText('50 selected (max 50).')).toBeInTheDocument();
    expect(readBoard(board.id).ids).toContain(spare.id);
  });

  it('asks for at least one task before review, and focuses the reason', async () => {
    const user = userEvent.setup();
    respond({ first: { items: [externalItem()] } });
    const onContinue = vi.fn();
    render(<SelectStep {...props({ onContinue })} />);
    await user.click(screen.getByRole('button', { name: 'Continue to review (0)' }));
    expect(onContinue).not.toHaveBeenCalled();
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Select at least one task.'));
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  });

  it('says when a search matches nothing, with a way back', async () => {
    const user = userEvent.setup();
    respond({ first: { items: [externalItem()] }, zzz: { items: [] } });
    render(<SelectStep {...props()} />);
    await screen.findByRole('table');
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'zzz{Enter}');
    expect(await screen.findByText(/No tasks match “zzz”\./)).toBeInTheDocument();
    expect(screen.getByRole('search', { name: 'Filter tasks' })).toBeInTheDocument();
  });

  it('shows and focuses a note left by the review step', async () => {
    respond({ first: { items: [] } });
    const board = externalBoard({ lastSyncedAt: fresh() });
    setBoardNotice(board.id, '1 of your selected tasks is no longer on the board, so it was removed from your selection. Check the selection, then continue.');
    render(<SelectStep {...props({ board })} />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('1 of your selected tasks is no longer on the board');
    await vi.waitFor(() => expect(note).toHaveFocus());
  });
  it('announces the page and its count once paging finishes, not while it loads', async () => {
    const user = userEvent.setup();
    let release: (response: Response) => void = () => {};
    const first = externalItem({ title: 'First page task' });
    const older = [externalItem({ title: 'Older one' }), externalItem({ title: 'Older two' })];
    fetchMock.mockImplementation(async (url: string) => {
      const cursor = new URL(url, 'http://x').searchParams.get('cursor');
      if (cursor === 'c2') return new Promise<Response>((resolve) => (release = resolve));
      return new Response(JSON.stringify({ items: [first], nextCursor: 'c2', statuses: [] }), { status: 200 });
    });
    render(<SelectStep {...props()} />);
    await screen.findByRole('checkbox', { name: /First page task/ });
    const pageStatus = screen.getByTestId('page-status');
    expect(pageStatus).toHaveAttribute('role', 'status');
    expect(pageStatus).toBeEmptyDOMElement();
    await user.click(screen.getByRole('button', { name: 'Older tasks' }));
    await new Promise((resolve) => setTimeout(resolve, 700));
    expect(pageStatus).toBeEmptyDOMElement();
    release(new Response(JSON.stringify({ items: older, nextCursor: null, statuses: [] }), { status: 200 }));
    await vi.waitFor(() => expect(pageStatus).toHaveTextContent('Page 2, 2 tasks'));
  });

  it('announces the first page after a filter change', async () => {
    const user = userEvent.setup();
    respond({ first: { items: [externalItem(), externalItem()] }, login: { items: [externalItem({ title: 'Login page' })] } });
    render(<SelectStep {...props()} />);
    await screen.findByRole('table');
    await user.type(screen.getByRole('searchbox', { name: 'Search' }), 'login{Enter}');
    await vi.waitFor(() => expect(screen.getByTestId('page-status')).toHaveTextContent('Page 1, 1 task'));
  });
});
