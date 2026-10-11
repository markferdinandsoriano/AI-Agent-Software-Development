import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  changeBoardTypeAction,
  deleteMcpConnectionAction,
  renameMcpConnectionAction,
  setMcpConnectionEnabledAction,
  testMcpConnectionAction,
} from '@/lib/actions/integrations';
import type * as Integrations from '@/lib/actions/integrations';
import type { ActionState } from '@/lib/actions/state';
import { apiSendNoContent } from '@/lib/api/client';
import { mcpDetail } from '../../../test/mcp-fixtures';
import { ConnectionActions } from './connection-actions';
import { StatusSection } from './status-section';

vi.mock('@/lib/actions/integrations', () => ({
  testMcpConnectionAction: vi.fn(),
  setMcpConnectionEnabledAction: vi.fn(),
  replaceMcpTokenAction: vi.fn(),
  renameMcpConnectionAction: vi.fn(),
  changeBoardTypeAction: vi.fn(),
  deleteMcpConnectionAction: vi.fn(),
  reauthorizeMcpConnectionAction: vi.fn(),
}));
// The real delete action runs in one test; its API call and navigation are stubbed.
vi.mock('@/lib/api/client', () => ({ apiSend: vi.fn(), apiSendNoContent: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));

type IntegrationsModule = typeof Integrations;
const idle = { status: 'idle' } as ActionState;
beforeEach(() => {
  for (const action of [testMcpConnectionAction, setMcpConnectionEnabledAction, renameMcpConnectionAction, changeBoardTypeAction, deleteMcpConnectionAction]) {
    vi.mocked(action).mockReset().mockResolvedValue(idle);
  }
});

describe('ConnectionActions', () => {
  it('keeps Test connection and Replace token visible and the rest in More', async () => {
    const user = userEvent.setup();
    const connection = mcpDetail({ name: 'ClickUp' });
    render(<ConnectionActions connection={connection} signInShown={false} />);
    expect(screen.getByRole('button', { name: 'Test connection' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Replace token…' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More actions for ClickUp' }));
    const menu = screen.getByRole('menu');
    expect(within(menu).getAllByRole('menuitem').map((item) => item.textContent)).toEqual(['Rename…', 'Change board type…', 'Disable', 'Delete…']);
  });

  it('replaces Test connection with a reason when disabled, and offers Enable in More', async () => {
    const user = userEvent.setup();
    render(<ConnectionActions connection={mcpDetail({ name: 'ClickUp', status: 'disabled' })} signInShown={false} />);
    expect(screen.queryByRole('button', { name: 'Test connection' })).not.toBeInTheDocument();
    expect(screen.getByText('Test connection: not available while disabled.')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'More actions for ClickUp' }));
    expect(screen.getByRole('menuitem', { name: 'Enable' })).toBeInTheDocument();
  });

  it('offers Sign in again for OAuth unless the Sign-in section already does', () => {
    const oauth = mcpDetail({ authType: 'oauth', secretLast4: null });
    const { rerender } = render(<ConnectionActions connection={oauth} signInShown={false} />);
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: 'Replace token…' })).not.toBeInTheDocument();
    rerender(<ConnectionActions connection={oauth} signInShown />);
    expect(screen.queryByRole('button', { name: 'Sign in again' })).not.toBeInTheDocument();
  });

  it('tests the connection, keeps focus on the button, and shows an error under the actions', async () => {
    const user = userEvent.setup();
    vi.mocked(testMcpConnectionAction).mockResolvedValue({ status: 'error', message: 'This server is disabled. Enable it first. The page has been refreshed.', fieldErrors: {}, values: {} });
    const connection = mcpDetail();
    render(<ConnectionActions connection={connection} signInShown={false} />);
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    expect(vi.mocked(testMcpConnectionAction).mock.calls[0]?.[1].get('connectionId')).toBe(connection.id);
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('This server is disabled. Enable it first.'));
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  });

  it('shows "Already queued" under the status when a check was waiting', async () => {
    const user = userEvent.setup();
    vi.mocked(testMcpConnectionAction).mockResolvedValue({ status: 'success', message: 'Checking the connection…', data: { enqueued: 'false' }, announced: true });
    const connection = mcpDetail({ status: 'connected' });
    render(
      <>
        <StatusSection connection={connection} manage />
        <ConnectionActions connection={connection} signInShown={false} />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Test connection' }));
    await vi.waitFor(() => expect(screen.getByText('Already queued: a check is waiting to run. This page updates when it finishes.')).toBeInTheDocument());
  });

  it('renames in a dialog that opens with the name selected and returns focus to More', async () => {
    const user = userEvent.setup();
    vi.mocked(renameMcpConnectionAction).mockResolvedValue({ status: 'success', message: 'Renamed to Board.', data: { name: 'Board' }, announced: true });
    render(<ConnectionActions connection={mcpDetail({ name: 'ClickUp' })} signInShown={false} />);
    await user.click(screen.getByRole('button', { name: 'More actions for ClickUp' }));
    await user.click(screen.getByRole('menuitem', { name: 'Rename…' }));
    const dialog = screen.getByRole('dialog', { name: 'Rename ClickUp' });
    const field = within(dialog).getByRole('textbox', { name: 'Name' });
    await vi.waitFor(() => expect(field).toHaveFocus());
    expect((field as HTMLInputElement).selectionEnd).toBe('ClickUp'.length);
    await user.clear(field);
    await user.type(field, 'Board');
    await user.click(within(dialog).getByRole('button', { name: 'Save name' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'More actions for ClickUp' })).toHaveFocus());
  });

  it('lists board types with the current one marked and unsupported ones not selectable', async () => {
    const user = userEvent.setup();
    render(<ConnectionActions connection={mcpDetail({ name: 'ClickUp', boardCount: 3 })} signInShown={false} />);
    await user.click(screen.getByRole('button', { name: 'More actions for ClickUp' }));
    await user.click(screen.getByRole('menuitem', { name: 'Change board type…' }));
    const dialog = screen.getByRole('dialog', { name: 'Change the board type of ClickUp?' });
    const select = within(dialog).getByRole('combobox', { name: 'Board type' });
    await vi.waitFor(() => expect(select).toHaveFocus());
    expect(within(dialog).getByRole('option', { name: 'ClickUp (current)' })).toBeEnabled();
    expect(within(dialog).getByRole('option', { name: 'Linear — import not yet supported' })).toBeDisabled();
    expect(within(dialog).getByText(/Its 3 boards and their tasks are removed from this platform and read again as ClickUp/)).toBeInTheDocument();
    await user.selectOptions(select, 'none');
    expect(within(dialog).getByText('Its 3 boards and their tasks are removed. No boards are read.')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep ClickUp' })).toBeInTheDocument();
  });

  it('confirms deletion with the typed name and says imported projects are kept', async () => {
    const user = userEvent.setup();
    vi.mocked(deleteMcpConnectionAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { confirmName: ['That doesn’t match. Type ClickUp exactly.'] },
      values: { confirmName: 'clickup' },
    });
    render(<ConnectionActions connection={mcpDetail({ name: 'ClickUp', toolCount: 4, boardCount: 2 })} signInShown={false} />);
    await user.click(screen.getByRole('button', { name: 'More actions for ClickUp' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete ClickUp?' });
    expect(dialog).toHaveAccessibleDescription(/Its stored credential, 4 tools, 2 boards and their tasks are deleted from this platform\..*Projects imported from it are kept/);
    const field = within(dialog).getByRole('textbox', { name: 'Type the server name to confirm' });
    await vi.waitFor(() => expect(field).toHaveFocus());
    await user.type(field, 'clickup');
    const submit = within(dialog).getByRole('button', { name: 'Delete server' });
    expect(submit).toBeEnabled();
    await user.click(submit);
    await vi.waitFor(() => expect(within(dialog).getByRole('textbox', { name: 'Type the server name to confirm' })).toHaveFocus());
    expect(within(dialog).getByRole('textbox', { name: 'Type the server name to confirm' })).toHaveAccessibleDescription(/That doesn’t match\. Type ClickUp exactly\./);
    await user.click(within(dialog).getByRole('button', { name: 'Keep server' }));
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'More actions for ClickUp' })).toHaveFocus());
  });

  it('keeps Delete server enabled while the name is empty, and answers a submit with the field error (house pattern, V-1)', async () => {
    const user = userEvent.setup();
    const actual = await vi.importActual<IntegrationsModule>('@/lib/actions/integrations');
    vi.mocked(deleteMcpConnectionAction).mockImplementation(actual.deleteMcpConnectionAction);
    vi.mocked(apiSendNoContent).mockReset();
    render(<ConnectionActions connection={mcpDetail({ name: 'ClickUp' })} signInShown={false} />);
    await user.click(screen.getByRole('button', { name: 'More actions for ClickUp' }));
    await user.click(screen.getByRole('menuitem', { name: 'Delete…' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete ClickUp?' });
    const field = within(dialog).getByRole('textbox', { name: 'Type the server name to confirm' });
    await vi.waitFor(() => expect(field).toHaveFocus());
    expect(field).toHaveValue('');
    const submit = within(dialog).getByRole('button', { name: 'Delete server' });
    expect(submit).toBeEnabled();
    expect(submit).not.toHaveAttribute('aria-disabled');
    await user.click(submit);
    const retyped = await within(dialog).findByRole('textbox', { name: 'Type the server name to confirm', description: /That doesn’t match\. Type ClickUp exactly\./ });
    await vi.waitFor(() => expect(retyped).toHaveFocus());
    expect(retyped).toHaveAttribute('aria-invalid', 'true');
    expect(apiSendNoContent).not.toHaveBeenCalled();
    expect(screen.getByRole('dialog', { name: 'Delete ClickUp?' })).toBeInTheDocument();
  });
});

describe('StatusSection', () => {
  it('words each status, and tells viewers who can act', () => {
    const { rerender } = render(<StatusSection connection={mcpDetail({ status: 'connecting' })} manage={false} />);
    expect(screen.getByText('Checking the server: connecting and reading its tool list.')).toBeInTheDocument();
    expect(screen.getByText('Owners and admins can test, sign in, disable or delete this server.')).toBeInTheDocument();
    rerender(<StatusSection connection={mcpDetail({ status: 'error', statusCode: 'auth_rejected', host: 'mcp.clickup.com' })} manage={false} />);
    expect(screen.getByText(/The server refused the token\. Replace the token, then the connection is checked again\. An owner or admin can fix this\./)).toBeInTheDocument();
    expect(screen.getByText('Server: clickup-mcp')).toBeInTheDocument();
    rerender(<StatusSection connection={mcpDetail({ status: 'disabled' })} manage enable={<button type="button">Enable</button>} />);
    expect(screen.getByText(/Disabled by an owner or admin\./)).toBeInTheDocument();
    expect(screen.getByText('Enable it to sync boards and check the connection again.')).toBeInTheDocument();
    expect(screen.queryByText(/Owners and admins can test/)).not.toBeInTheDocument();
  });
});
