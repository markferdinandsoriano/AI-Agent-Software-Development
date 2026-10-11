import { fireEvent, render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ExternalItem } from '@aico/shared';
import { createImportAction, previewImportAction, requestItemDetailsAction } from '@/lib/actions/integrations';
import type { ActionState } from '@/lib/actions/state';
import { createSelection } from '@/lib/import/selection';
import { readBoard, resetImportStore, writeSelection } from '@/lib/import/store';
import { externalBoard, externalItem, mcpId } from '../../../test/mcp-fixtures';
import type { ImportConnection } from './import-flow';
import { ReviewStep } from './review-step';

vi.mock('@/lib/actions/integrations', () => ({ createImportAction: vi.fn(), previewImportAction: vi.fn(), requestItemDetailsAction: vi.fn() }));

const connection: ImportConnection = { id: mcpId(), name: 'ClickUp', provider: 'clickup', status: 'connected', authType: 'bearer', host: 'mcp.clickup.com', boardCount: 1 };
const fetchMock = vi.fn();
const preview = (over = {}) => ({ ok: true as const, preview: { brief: 'BRIEF TEXT: Login page', length: 1234, max: 20000, tooLarge: false, clippedCount: 0, ...over } });

function setup(items: ExternalItem[]) {
  const board = externalBoard({ name: 'Sprint 12' });
  writeSelection(board.id, createSelection(50, items.map((item) => item.id)), items.map((item) => ({ id: item.id, key: item.key, title: item.title })));
  fetchMock.mockImplementation(async () => new Response(JSON.stringify({ items, nextCursor: null, statuses: [] }), { status: 200 }));
  const onChangeSelection = vi.fn();
  const view = render(<ReviewStep connection={connection} board={board} onChangeSelection={onChangeSelection} onBoardGone={vi.fn()} />);
  return { board, onChangeSelection, ...view };
}

beforeEach(() => {
  resetImportStore();
  fetchMock.mockReset();
  vi.mocked(createImportAction).mockReset();
  vi.mocked(previewImportAction).mockReset().mockResolvedValue(preview());
  vi.mocked(requestItemDetailsAction).mockReset().mockResolvedValue({ ok: true, enqueued: true });
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

describe('ReviewStep', () => {
  it('lists the tasks, prefills the name with the board, and shows the API’s brief with its length', async () => {
    const items = [externalItem({ key: 'ENG-1', title: 'Login page' }), externalItem({ title: 'Logout' }), externalItem({ title: 'Signup' })];
    const { board } = setup(items);
    expect(screen.getByRole('heading', { name: 'Tasks in this import (3)' })).toBeInTheDocument();
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('Sprint 12');
    const region = await screen.findByRole('region', { name: 'Brief preview' });
    expect(region).toHaveTextContent('BRIEF TEXT: Login page');
    expect(screen.getByText('1,234 / 20,000 characters')).toBeInTheDocument();
    expect(previewImportAction).toHaveBeenCalledWith({ boardId: board.id, itemIds: items.map((item) => item.id), note: '' });
    expect(requestItemDetailsAction).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Create project from 3 tasks' })).not.toHaveAttribute('aria-disabled');
  });

  it('loads ticket details first, and keeps Create unavailable until the preview loads', async () => {
    const items = [externalItem({ detailsFetched: true }), externalItem({ detailsFetched: false }), externalItem({ detailsFetched: false })];
    const { board } = setup(items);
    expect(await screen.findByText('Loading ticket details… 1 of 3')).toBeInTheDocument();
    expect(requestItemDetailsAction).toHaveBeenCalledWith(board.id, items.map((item) => item.id));
    expect(previewImportAction).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'Create project from 3 tasks' })).toHaveAttribute('aria-disabled', 'true');
  });

  it('warns which tasks import without a description', async () => {
    setup([externalItem({ title: 'No details', detailsFailed: true }), externalItem()]);
    const warning = await screen.findByText(/2 tasks will be imported|1 task will be imported without a description/);
    expect(within(warning.closest('[role="note"]') as HTMLElement).getByText('No details')).toBeInTheDocument();
  });

  it('sends the same idempotency key for a retry and a new one when the note changes', async () => {
    const user = userEvent.setup();
    vi.mocked(createImportAction).mockResolvedValue({ status: 'error', message: 'Can’t reach the API.', fieldErrors: {}, values: {} } satisfies ActionState);
    setup([externalItem()]);
    await screen.findByRole('region', { name: 'Brief preview' });
    const create = screen.getByRole('button', { name: 'Create project from 1 task' });
    await user.click(create);
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Can’t reach the API.'));
    await user.click(screen.getByRole('button', { name: 'Create project from 1 task' }));
    await vi.waitFor(() => expect(createImportAction).toHaveBeenCalledTimes(2));
    const keyOf = (call: number) => (vi.mocked(createImportAction).mock.calls[call]?.[1] as FormData).get('idempotencyKey');
    expect(keyOf(0)).toMatch(/^[0-9a-f-]{36}$/);
    expect(keyOf(1)).toBe(keyOf(0));
    await user.type(screen.getByRole('textbox', { name: 'Note for the CEO agent' }), 'Ship it');
    await user.click(screen.getByRole('button', { name: 'Create project from 1 task' }));
    await vi.waitFor(() => expect(createImportAction).toHaveBeenCalledTimes(3));
    expect(keyOf(2)).not.toBe(keyOf(0));
    expect((vi.mocked(createImportAction).mock.calls[2]?.[1] as FormData).get('note')).toBe('Ship it');
  });

  it('replaces Create with the reason when the brief is too large, with links back', async () => {
    vi.mocked(previewImportAction).mockResolvedValue(preview({ tooLarge: true, length: 21500 }));
    const { onChangeSelection } = setup([externalItem()]);
    expect(await screen.findByText(/Create project: not available\. The task titles and your note alone come to 21,500 characters/)).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Create project from/ })).not.toBeInTheDocument();
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: 'Edit the note' }));
    expect(screen.getByRole('textbox', { name: 'Note for the CEO agent' })).toHaveFocus();
    await user.click(screen.getAllByRole('button', { name: 'Change selection' }).at(-1)!);
    expect(onChangeSelection).toHaveBeenCalled();
  });

  it('notes clipped descriptions', async () => {
    vi.mocked(previewImportAction).mockResolvedValue(preview({ clippedCount: 2 }));
    setup([externalItem()]);
    expect(await screen.findByText(/Some descriptions were shortened to fit the 20,000-character limit\./)).toBeInTheDocument();
  });

  it('goes back to selection without the tasks that left the board', async () => {
    const user = userEvent.setup();
    const kept = externalItem({ title: 'Kept' });
    const gone = externalItem({ title: 'Gone' });
    vi.mocked(createImportAction).mockResolvedValue({
      status: 'error',
      message: 'Not found',
      fieldErrors: {},
      values: {},
      details: { reason: 'items_not_found', missingItemIds: gone.id, missingCount: '1' },
    } satisfies ActionState);
    const { board, onChangeSelection } = setup([kept, gone]);
    await screen.findByRole('region', { name: 'Brief preview' });
    await user.click(screen.getByRole('button', { name: 'Create project from 2 tasks' }));
    await vi.waitFor(() => expect(onChangeSelection).toHaveBeenCalled());
    expect(readBoard(board.id).ids).toEqual([kept.id]);
    expect(readBoard(board.id).notice).toBe('1 of your selected tasks is no longer on the board, so it was removed from your selection. Check the selection, then continue.');
  });

  it('shows the missing CEO with a link to register one, keeping name and note', async () => {
    const user = userEvent.setup();
    vi.mocked(createImportAction).mockResolvedValue({
      status: 'error',
      message: 'No CEO agent can take this brief. Register a CEO agent, or re-enable one that is disabled or suspended, then create the project again.',
      fieldErrors: {},
      values: {},
      link: { href: '/organization/agents/new', label: 'Register agent' },
    } satisfies ActionState);
    setup([externalItem()]);
    await screen.findByRole('region', { name: 'Brief preview' });
    await user.type(screen.getByRole('textbox', { name: 'Note for the CEO agent' }), 'Goal');
    await user.click(screen.getByRole('button', { name: 'Create project from 1 task' }));
    await vi.waitFor(() => expect(screen.getByRole('link', { name: 'Register agent' })).toBeInTheDocument());
    expect(screen.getByRole('textbox', { name: 'Note for the CEO agent' })).toHaveValue('Goal');
    expect(screen.getByRole('textbox', { name: 'Project name' })).toHaveValue('Sprint 12');
  });
  it('counts the note as the server does: trimmed, red only past 4,000 characters', async () => {
    setup([externalItem()]);
    await screen.findByRole('region', { name: 'Brief preview' });
    const textbox = screen.getByRole('textbox', { name: 'Note for the CEO agent' });
    fireEvent.change(textbox, { target: { value: `${'a'.repeat(4000)} ` } });
    const atLimit = screen.getByText('4,000 / 4,000 characters');
    expect(atLimit).not.toHaveClass('text-destructive');
    expect(atLimit).toHaveClass('text-muted-foreground');
    fireEvent.change(textbox, { target: { value: ` ${'a'.repeat(4001)} ` } });
    expect(screen.getByText('4,001 / 4,000 characters')).toHaveClass('text-destructive');
  });

  it('announces when the ticket details can’t be checked, with a retry', async () => {
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed'));
    setup([externalItem()]);
    // An alert of its own (the form's alert region stays empty), so it is announced when it appears (SC 4.1.3).
    expect(await screen.findByText('Couldn’t check the ticket details.')).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('announces when the preview can’t be built, and still allows Create', async () => {
    vi.mocked(previewImportAction).mockResolvedValue({ ok: false, code: 'API_UNREACHABLE', message: 'Can’t reach the API.' });
    setup([externalItem()]);
    // An alert of its own (the form's alert region stays empty), so it is announced when it appears (SC 4.1.3).
    expect(await screen.findByText('Couldn’t build the preview.')).toHaveAttribute('role', 'alert');
    expect(screen.getByRole('button', { name: 'Create project from 1 task' })).not.toHaveAttribute('aria-disabled');
  });
});
