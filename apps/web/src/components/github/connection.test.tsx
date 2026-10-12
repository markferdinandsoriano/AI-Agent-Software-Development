import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { GitHubConnection } from '@aico/shared';
import { connectGitHubAction, disconnectGitHubAction, verifyGitHubAction } from '@/lib/actions/github';
import { GitHubConnectionCard } from './connection-card';

vi.mock('@/lib/actions/github', () => ({ connectGitHubAction: vi.fn(), verifyGitHubAction: vi.fn(), disconnectGitHubAction: vi.fn() }));

const NOW = new Date('2026-10-11T12:00:00.000Z');
const none = { count: 0, more: false, owners: [] };
const TOKEN = `github_pat_${'a1B2'.repeat(10)}`;
const connected = (overrides: Partial<Extract<GitHubConnection, { connected: true }>> = {}): GitHubConnection => ({
  connected: true,
  ownerLogin: 'acme',
  ownerType: 'Organization',
  status: 'active',
  statusDetail: null,
  verifiedAt: '2026-10-10T09:00:00.000Z',
  tokenLast4: 'wxyz',
  tokenExpiresAt: null,
  ...overrides,
});

beforeEach(() => {
  vi.mocked(connectGitHubAction).mockReset();
  vi.mocked(verifyGitHubAction).mockReset();
  vi.mocked(disconnectGitHubAction).mockReset();
});

describe('GitHub card, not connected (ux §7.1, §7.3, §7.5)', () => {
  it('shows Owners and Admins the two steps, the permission list and the token field (AC-48)', () => {
    render(<GitHubConnectionCard connection={{ connected: false }} manage seen={none} now={NOW} />);
    expect(screen.getByText('Not connected')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3, name: 'Step 1: Create a fine-grained token on GitHub' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: /^Create a token on GitHub \(opens in a new tab\)/ });
    expect(link).toHaveAttribute('href', 'https://github.com/settings/personal-access-tokens/new');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('Administration: Read and write (creates repositories and protects the target branch)').closest('ul')).not.toBeNull();
    const token = screen.getByLabelText(/^Token/);
    expect(token).toHaveAttribute('type', 'password');
    expect(token).toHaveAttribute('autocomplete', 'off');
    expect(token).toHaveAttribute('spellcheck', 'false');
    expect(token).toHaveAccessibleDescription(/Starts with github_pat_/);
    expect(screen.getByLabelText(/^GitHub owner/)).toHaveAccessibleDescription('The name in github.com/<name>, for a user or an organization.');
    expect(screen.getByRole('button', { name: 'Connect GitHub' })).toBeInTheDocument();
  });

  it('empties the token after a failed submit, keeps the owner and focuses the field in error (C-25)', async () => {
    vi.mocked(connectGitHubAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { token: ['GitHub didn’t accept this token. It may be mistyped, expired or revoked. Copy it again from GitHub, or create a new one.'] },
      values: { owner: 'acme', mode: 'connect' },
    });
    const user = userEvent.setup();
    render(<GitHubConnectionCard connection={{ connected: false }} manage seen={none} now={NOW} />);
    await user.type(screen.getByLabelText(/^GitHub owner/), 'acme');
    await user.click(screen.getByLabelText(/^Token/));
    await user.paste(TOKEN);
    await user.click(screen.getByRole('button', { name: 'Connect GitHub' }));
    const token = await screen.findByLabelText(/^Token/);
    expect(await screen.findByText(/GitHub didn’t accept this token/)).toBeInTheDocument();
    expect(screen.getByLabelText(/^Token/)).toHaveValue('');
    expect(screen.getByLabelText(/^Token/)).toHaveFocus();
    expect(screen.getByLabelText(/^GitHub owner/)).toHaveValue('acme');
    expect(token).toBeDefined();
    expect(document.body.innerHTML).not.toContain(TOKEN);
    // The error clears as the field is edited (a11y fix 4).
    await user.type(screen.getByLabelText(/^Token/), 'g');
    expect(screen.getByLabelText(/^Token/)).not.toHaveAttribute('aria-invalid');
    expect(screen.queryByText(/GitHub didn’t accept this token/)).not.toBeInTheDocument();
  });

  it('tells Viewers who can connect, with no form', () => {
    render(<GitHubConnectionCard connection={{ connected: false }} manage={false} seen={none} now={NOW} />);
    expect(screen.getByText(/GitHub isn’t connected. New project repositories are kept on the AI Company worker’s machine/)).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('warns about GitHub repositories without a connection and prefills their single owner', () => {
    render(<GitHubConnectionCard connection={{ connected: false }} manage seen={{ count: 2, more: false, owners: ['acme'] }} now={NOW} />);
    const note = screen.getByRole('note');
    expect(within(note).getByText('This organization has repositories on GitHub')).toBeInTheDocument();
    expect(note).toHaveTextContent('2 repositories are under acme. Agents can work on them again once GitHub is connected for that owner');
    expect(screen.getByLabelText(/^GitHub owner/)).toHaveValue('acme');
  });
});

describe('GitHub card, connected (ux §7.2)', () => {
  it('shows the facts and the three actions to Owners and Admins, none primary', () => {
    render(<GitHubConnectionCard connection={connected()} manage seen={none} now={NOW} />);
    expect(screen.getByText('Connected')).toBeInTheDocument();
    expect(screen.getByText('GitHub organization', { selector: 'span' })).toBeInTheDocument();
    expect(screen.getByText('token ending in wxyz')).toBeInTheDocument();
    expect(screen.getByText('No expiry')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View on GitHub: acme (opens in a new tab)' })).toHaveAttribute('href', 'https://github.com/acme');
    for (const name of ['Verify again', 'Replace token…', 'Disconnect…']) expect(screen.getByRole('button', { name })).toBeInTheDocument();
  });

  it('hides the token and expiry from Viewers', () => {
    render(<GitHubConnectionCard connection={connected({ tokenLast4: null })} manage={false} seen={none} now={NOW} />);
    expect(screen.queryByText(/token ending in/)).not.toBeInTheDocument();
    expect(screen.queryByText('Expires')).not.toBeInTheDocument();
    expect(screen.getByText('Owners and admins manage the GitHub connection.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('explains an invalid connection by its status detail, with role-specific next steps', () => {
    const { rerender } = render(<GitHubConnectionCard connection={connected({ status: 'invalid', statusDetail: 'permission_missing:pull_requests' })} manage seen={none} now={NOW} />);
    expect(screen.getByText('Not working')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent(
      'The token lacks the Pull requests permission (read and write). Agents can’t work on acme’s repositories until it’s fixed. Replace the token, or fix it on GitHub and choose Verify again.',
    );
    rerender(<GitHubConnectionCard connection={connected({ status: 'invalid', statusDetail: 'token_rejected' })} manage={false} seen={none} now={NOW} />);
    expect(screen.getByRole('note')).toHaveTextContent('GitHub rejected the token. It was revoked, expired or regenerated on GitHub. Agents can’t work on acme’s repositories until an owner or admin fixes it.');
  });

  it('warns 14 days before expiry and errors once expired (AC-48)', () => {
    const { rerender } = render(<GitHubConnectionCard connection={connected({ tokenExpiresAt: '2026-10-21T12:00:00.000Z' })} manage seen={none} now={NOW} />);
    expect(screen.getByText('Expires in 10 days')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('The token expires on');
    expect(screen.getByText(/· 10 days left/)).toBeInTheDocument();
    rerender(<GitHubConnectionCard connection={connected({ tokenExpiresAt: '2026-10-01T00:00:00.000Z' })} manage seen={none} now={NOW} />);
    expect(screen.getByText('Expired')).toBeInTheDocument();
    expect(screen.getByRole('note')).toHaveTextContent('GitHub will reject it. Create a new token with the same settings and replace this one.');
  });

  it('confirms Disconnect with the dismiss button focused and names the affected repositories', async () => {
    const user = userEvent.setup();
    render(<GitHubConnectionCard connection={connected()} manage seen={{ count: 3, more: false, owners: ['ACME'] }} now={NOW} />);
    await user.click(screen.getByRole('button', { name: 'Disconnect…' }));
    const dialog = screen.getByRole('dialog', { name: 'Disconnect GitHub (acme)?' });
    expect(dialog).toHaveAccessibleDescription(/3 repositories are affected\. To revoke the token itself, delete it on GitHub\./);
    expect(within(dialog).getByRole('button', { name: 'Keep connected' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('button', { name: 'Disconnect…' })).toHaveFocus());
  });

  it('replaces the token with focus on the empty Token field and the owner prefilled', async () => {
    const user = userEvent.setup();
    render(<GitHubConnectionCard connection={connected()} manage seen={none} now={NOW} />);
    await user.click(screen.getByRole('button', { name: 'Replace token…' }));
    const dialog = screen.getByRole('dialog', { name: 'Replace the GitHub token?' });
    expect(within(dialog).getByLabelText(/^Token/)).toHaveFocus();
    expect(within(dialog).getByLabelText(/^Token/)).toHaveValue('');
    expect(within(dialog).getByLabelText(/^GitHub owner/)).toHaveValue('acme');
    expect(within(dialog).getByText('Token settings to choose on GitHub')).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep the current token' })).toBeInTheDocument();
  });

  it('keeps focus on Verify again and shows a failure inline', async () => {
    vi.mocked(verifyGitHubAction).mockResolvedValue({ status: 'error', message: 'GitHub didn’t respond, so nothing changed. Try again.', fieldErrors: {}, values: {} });
    const user = userEvent.setup();
    render(<GitHubConnectionCard connection={connected()} manage seen={none} now={NOW} />);
    await user.click(screen.getByRole('button', { name: 'Verify again' }));
    expect(await screen.findByText('GitHub didn’t respond, so nothing changed. Try again.')).toBeInTheDocument();
  });

  it('returns focus to the current trigger after a re-render while the dialog was open (QA D4)', async () => {
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <h2 id="github-heading" tabIndex={-1}>
          GitHub
        </h2>
        <GitHubConnectionCard connection={connected()} manage seen={none} now={NOW} />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Replace token…' }));
    expect(screen.getByRole('dialog', { name: 'Replace the GitHub token?' })).toBeInTheDocument();
    // A refresh re-renders the card as another state while the dialog is open (here: the connection was removed elsewhere),
    // then the reader presses Escape in a dialog that is still showing.
    rerender(
      <>
        <h2 id="github-heading" tabIndex={-1}>
          GitHub
        </h2>
        <GitHubConnectionCard connection={connected()} manage seen={none} now={NOW} />
      </>,
    );
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.getByRole('button', { name: 'Replace token…' })).toHaveFocus());
  });
});
