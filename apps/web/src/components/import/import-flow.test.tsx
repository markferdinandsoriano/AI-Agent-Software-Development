import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resetImportStore } from '@/lib/import/store';
import { externalBoard, mcpId } from '../../../test/mcp-fixtures';
import { type ImportConnection, ImportFlow } from './import-flow';

const push = vi.fn();
const replace = vi.fn();
const router = { push, replace, refresh: vi.fn() };
vi.mock('next/navigation', () => ({ useRouter: () => router }));
vi.mock('@/lib/actions/integrations', () => ({ syncBoardAction: vi.fn(async () => ({ ok: true, enqueued: true })), previewImportAction: vi.fn(), createImportAction: vi.fn(), requestItemDetailsAction: vi.fn() }));

const conn = (over: Partial<ImportConnection> = {}): ImportConnection => ({
  id: mcpId(),
  name: 'ClickUp',
  provider: 'clickup',
  status: 'connected',
  authType: 'bearer',
  host: 'mcp.clickup.com',
  boardCount: 2,
  ...over,
});

const base = {
  hasServers: true,
  hasBoardServers: true,
  waiting: [],
  unavailable: false,
  fromMcp: false,
};

beforeEach(() => {
  push.mockReset();
  replace.mockReset();
  resetImportStore();
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ items: [], nextCursor: null, statuses: [] }), { status: 200 })));
});
afterEach(() => vi.unstubAllGlobals());

describe('ImportFlow', () => {
  it('shows a numbered stepper with the current step and the step heading', () => {
    const connection = conn();
    render(<ImportFlow {...base} step={1} connections={[connection]} connection={connection} boards={[externalBoard()]} board={null} />);
    const nav = screen.getByRole('navigation', { name: 'Import steps' });
    expect(within(nav).getByText('1 Source')).toHaveAttribute('aria-current', 'step');
    expect(within(nav).getByText(/2 Select tasks/)).toHaveTextContent('2 Select tasks, not started');
    expect(within(nav).getByText('Step 1 of 3: Source')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: 'Choose a board' })).toBeInTheDocument();
    expect(document.title).toBe('Import tasks: step 1 of 3, Source');
  });

  it('asks for a board before continuing, then goes to step 2 with it', async () => {
    const user = userEvent.setup();
    const connection = conn();
    const boards = [externalBoard({ name: 'Backlog', itemCount: 1 }), externalBoard({ name: 'Sprint 12', path: 'Eng / Q4', itemCount: 12 })];
    render(<ImportFlow {...base} step={1} connections={[connection]} connection={connection} boards={boards} board={null} />);
    expect(screen.getByText('From ClickUp (ClickUp).')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Sprint 12' })).toHaveAccessibleDescription(/Eng \/ Q4 · 12 tasks · Synced/);
    await user.click(screen.getByRole('button', { name: 'Continue to select tasks' }));
    expect(screen.getByText('Choose a board.')).toBeInTheDocument();
    expect(screen.getByRole('radio', { name: 'Backlog' })).toHaveFocus();
    expect(push).not.toHaveBeenCalled();
    await user.click(screen.getByRole('radio', { name: 'Sprint 12' }));
    await user.click(screen.getByRole('button', { name: 'Continue to select tasks' }));
    expect(push).toHaveBeenCalledWith(`/tasks/import?connection=${connection.id}&board=${boards[1]!.id}&step=2`);
  });

  it('offers a server select only when there is a choice, labelling failed ones', async () => {
    const user = userEvent.setup();
    const a = conn({ name: 'ClickUp' });
    const b = conn({ name: 'Work board', status: 'error' });
    render(<ImportFlow {...base} step={1} connections={[a, b]} connection={a} boards={[]} board={null} />);
    const select = screen.getByRole('combobox', { name: 'Server' });
    expect(within(select).getByRole('option', { name: 'Work board · ClickUp (connection failed — last sync)' })).toBeInTheDocument();
    await user.selectOptions(select, b.id);
    expect(replace).toHaveBeenCalledWith(`/tasks/import?connection=${b.id}`, { scroll: false });
    expect(screen.getByText(/ClickUp returned no boards for ClickUp\./)).toBeInTheDocument();
  });

  it('explains when no board server is connected', () => {
    render(<ImportFlow {...base} hasBoardServers={false} step={1} connections={[]} connection={null} boards={[]} board={null} />);
    expect(screen.getByRole('heading', { name: 'No task board connected' })).toBeInTheDocument();
    expect(screen.getByText(/Your MCP servers aren’t task boards this platform can import from\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to MCP Servers' })).toHaveAttribute('href', '/mcp');
  });

  it('says a board from the URL isn’t available', () => {
    const connection = conn();
    render(<ImportFlow {...base} unavailable step={1} connections={[connection]} connection={connection} boards={[externalBoard()]} board={null} />);
    expect(screen.getByRole('note')).toHaveTextContent('That board isn’t available. It may have been removed by a refresh, or it belongs to another organization. Choose a board below.');
  });

  it('falls back from step 3 to step 2 when the selection was lost, with a note', async () => {
    const connection = conn();
    const board = externalBoard();
    render(<ImportFlow {...base} step={3} connections={[connection]} connection={connection} boards={[board]} board={board} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Select tasks' })).toBeInTheDocument();
    expect(replace).toHaveBeenCalledWith(`/tasks/import?connection=${connection.id}&board=${board.id}&step=2`, { scroll: false });
    expect(await screen.findByText('Your selection was cleared when the page reloaded. Select the tasks again.')).toBeInTheDocument();
  });

  it('moves focus to the step heading on a step change and links completed steps', () => {
    const connection = conn();
    const board = externalBoard();
    const { rerender } = render(<ImportFlow {...base} step={1} connections={[connection]} connection={connection} boards={[board]} board={board} />);
    rerender(<ImportFlow {...base} step={2} connections={[connection]} connection={connection} boards={[board]} board={board} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Select tasks' })).toHaveFocus();
    expect(screen.getByRole('link', { name: '1 Source, completed' })).toHaveAttribute('href', `/tasks/import?connection=${connection.id}&board=${board.id}&step=1`);
  });
});
