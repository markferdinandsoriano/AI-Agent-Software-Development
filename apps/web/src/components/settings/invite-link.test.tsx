import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { InviteLink } from './invite-link';

describe('InviteLink', () => {
  afterEach(() => vi.restoreAllMocks());

  it('shows the absolute link, says it is shown once, and announces the copy', async () => {
    const user = userEvent.setup();
    render(<InviteLink path="/invite/abc123" />);
    const input = await screen.findByLabelText('Invitation link');
    expect(input).toHaveValue(`${window.location.origin}/invite/abc123`);
    expect(screen.getByText(/will not be shown again/i)).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Copy invitation link' }));
    expect(await navigator.clipboard.readText()).toBe(`${window.location.origin}/invite/abc123`);
    expect(screen.getByRole('status')).toHaveTextContent('Copied');
  });

  it('says so when the clipboard is unavailable', async () => {
    const user = userEvent.setup();
    render(<InviteLink path="/invite/abc123" />);
    await screen.findByLabelText('Invitation link');
    vi.spyOn(navigator.clipboard, 'writeText').mockRejectedValue(new Error('denied'));
    await user.click(screen.getByRole('button', { name: 'Copy invitation link' }));
    expect(screen.getByRole('status')).toHaveTextContent('Could not copy');
  });
});
