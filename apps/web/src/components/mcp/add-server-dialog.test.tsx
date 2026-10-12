import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Button } from '@aico/ui';
import { addMcpServerAction } from '@/lib/actions/integrations';
import type { ActionState } from '@/lib/actions/state';
import { AddServerDialog } from './add-server-dialog';

vi.mock('@/lib/actions/integrations', () => ({ addMcpServerAction: vi.fn() }));

const TOKEN = 'tok_secret_123456';

/** The token input (its label "API token" is also the auth radio's). */
function tokenField(dialog: HTMLElement): HTMLInputElement {
  const input = dialog.querySelector<HTMLInputElement>('input[name="token"]');
  if (!input) throw new Error('no token field');
  expect(input).toHaveAccessibleName('API token');
  return input;
}

async function openDialog(initialPreset?: 'clickup') {
  const user = userEvent.setup();
  render(<AddServerDialog trigger={<Button>Add server</Button>} {...(initialPreset ? { initialPreset } : {})} />);
  await user.click(screen.getByRole('button', { name: 'Add server' }));
  return { user, dialog: screen.getByRole('dialog', { name: 'Add an MCP server' }) };
}

beforeEach(() => {
  vi.mocked(addMcpServerAction).mockReset();
});

describe('AddServerDialog', () => {
  it('explains where the token goes, starts with no preset chosen, and focuses the first preset', async () => {
    const { dialog } = await openDialog();
    expect(dialog).toHaveAccessibleDescription('Only the platform’s worker contacts this server. Tokens are stored encrypted and are never shown again.');
    const radios = within(dialog).getAllByRole('radio', { name: /ClickUp|Linear|Atlassian|GitHub|Another server/ });
    expect(radios.every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    expect(within(dialog).getByRole('radio', { name: 'ClickUp' })).toHaveFocus();
    expect(within(dialog).getByRole('group', { name: 'Server' })).toBeInTheDocument();
  });

  it('fills name and URL from a preset, defaults to OAuth, and never overwrites typed text', async () => {
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('radio', { name: 'ClickUp' }));
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('ClickUp');
    expect(within(dialog).getByRole('textbox', { name: 'Server URL' })).toHaveValue('https://mcp.clickup.com/mcp');
    expect(within(dialog).getByRole('radio', { name: 'OAuth sign-in' })).toBeChecked();
    // Another preset replaces preset values…
    await user.click(within(dialog).getByRole('radio', { name: 'Linear' }));
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('Linear');
    // …but not typed ones.
    await user.clear(within(dialog).getByRole('textbox', { name: 'Name' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Our board');
    await user.click(within(dialog).getByRole('radio', { name: 'ClickUp' }));
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('Our board');
    expect(within(dialog).getByRole('textbox', { name: 'Server URL' })).toHaveValue('https://mcp.clickup.com/mcp');
    expect(within(dialog).getByText(/Linear’s hosted MCP server\. Import not yet supported\./)).toBeInTheDocument();
  });

  it('asks for a password-type token with autocomplete off, and hides it for OAuth while keeping it in memory', async () => {
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('radio', { name: 'Another server' }));
    expect(within(dialog).getByRole('radio', { name: 'API token' })).toBeChecked();
    const token = tokenField(dialog);
    expect(token).toHaveAttribute('type', 'password');
    expect(token).toHaveAttribute('autocomplete', 'off');
    await user.type(token, TOKEN);
    await user.click(within(dialog).getByRole('radio', { name: 'OAuth sign-in' }));
    expect(dialog.querySelector('input[name="token"]')).not.toBeInTheDocument();
    expect(within(dialog).getByText('Use my own OAuth app (optional)')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Add and sign in' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('radio', { name: 'API token' }));
    expect(tokenField(dialog)).toHaveValue(TOKEN);
    expect(within(dialog).getByRole('button', { name: 'Add server' })).toBeInTheDocument();
  });

  it('submits the chosen values and shows an error in the dialog, focused, with the token cleared', async () => {
    vi.mocked(addMcpServerAction).mockResolvedValue({
      status: 'error',
      message: 'This organization already has 20 servers, the most allowed. Delete one first.',
      fieldErrors: {},
      values: {},
    } satisfies ActionState);
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('radio', { name: 'Another server' }));
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Board');
    await user.type(within(dialog).getByRole('textbox', { name: 'Server URL' }), 'https://mcp.example.com');
    await user.type(tokenField(dialog), TOKEN);
    await user.click(within(dialog).getByRole('button', { name: 'Add server' }));
    const submitted = vi.mocked(addMcpServerAction).mock.calls[0]?.[1] as FormData;
    expect(Object.fromEntries(submitted.entries())).toMatchObject({ preset: 'custom', name: 'Board', url: 'https://mcp.example.com', authType: 'bearer', token: TOKEN });
    await vi.waitFor(() => expect(within(dialog).getByRole('alert')).toHaveTextContent('This organization already has 20 servers'));
    await vi.waitFor(() => expect(within(dialog).getByRole('alert')).toHaveFocus());
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveValue('Board');
    expect(tokenField(dialog)).toHaveValue('');
  });

  it('moves focus to the first invalid field', async () => {
    vi.mocked(addMcpServerAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { name: ['Enter a name.'] },
      values: {},
    } satisfies ActionState);
    const { user, dialog } = await openDialog('clickup');
    await user.clear(within(dialog).getByRole('textbox', { name: 'Name' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add and sign in' }));
    await vi.waitFor(() => expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveFocus());
    expect(within(dialog).getByRole('textbox', { name: 'Name' })).toHaveAccessibleDescription(/Enter a name\./);
  });

  it('moves focus to the first preset when none was chosen', async () => {
    vi.mocked(addMcpServerAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { preset: ['Choose a server, or “Another server”.'] },
      values: {},
    } satisfies ActionState);
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('button', { name: 'Add server' }));
    await vi.waitFor(() => expect(within(dialog).getByRole('radio', { name: 'ClickUp' })).toHaveFocus());
    expect(within(dialog).getByRole('group', { name: 'Server' })).toHaveAccessibleDescription('Choose a server, or “Another server”.');
  });

  it('closes after a bearer add', async () => {
    vi.mocked(addMcpServerAction).mockResolvedValue({
      status: 'success',
      message: 'Board added. Checking the connection…',
      data: { connectionId: '0190a000-0000-7000-8000-0000000000aa', name: 'Board' },
      announced: true,
    } satisfies ActionState);
    const { user, dialog } = await openDialog();
    await user.click(within(dialog).getByRole('radio', { name: 'Another server' }));
    await user.click(within(dialog).getByRole('button', { name: 'Add server' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
  });

  it('closes on Escape and returns focus to the trigger, discarding typed values', async () => {
    const { user, dialog } = await openDialog();
    await user.type(within(dialog).getByRole('textbox', { name: 'Name' }), 'Typed');
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Add server' })).toHaveFocus();
    await user.click(screen.getByRole('button', { name: 'Add server' }));
    expect(screen.getByRole('textbox', { name: 'Name' })).toHaveValue('');
  });
});
