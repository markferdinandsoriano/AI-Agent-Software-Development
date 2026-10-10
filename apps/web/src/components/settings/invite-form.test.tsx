import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActionState } from '@/lib/actions/state';
import { createInvitationAction } from '@/lib/actions/invitations';
import { InviteForm } from './invite-form';

vi.mock('@/lib/actions/invitations', () => ({ createInvitationAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const success: ActionState = {
  status: 'success',
  message: 'Invitation created for a@example.com.',
  data: { acceptPath: '/invite/abc123', email: 'a@example.com' },
};
const superseded: ActionState = { ...success, data: { ...success.data, replaced: 'true' } };
const failure: ActionState = { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors: { email: ['Enter a valid email address'] }, values: { email: 'nope', role: 'VIEWER' } };

beforeEach(() => vi.mocked(createInvitationAction).mockReset());

describe('InviteForm', () => {
  it('keeps the one-time link after a failed second submission and announces success only via the toast', async () => {
    const user = userEvent.setup();
    vi.mocked(createInvitationAction).mockResolvedValueOnce(success).mockResolvedValueOnce(failure);
    render(<InviteForm roles={['ADMIN', 'VIEWER']} />);

    await user.type(screen.getByLabelText(/Email/), 'a@example.com');
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    await waitFor(() => expect(screen.getByLabelText('Invitation link')).toHaveValue(`${window.location.origin}/invite/abc123`));
    // The toast announces the success; the inline status region must not repeat it.
    const inline = screen.getAllByRole('status').map((node) => node.textContent);
    expect(inline.join(' ')).not.toContain('Invitation created for');

    await user.type(screen.getByLabelText(/Email/), 'nope');
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    expect(await screen.findByText('Enter a valid email address')).toBeInTheDocument();
    expect(screen.getByLabelText('Invitation link')).toHaveValue(`${window.location.origin}/invite/abc123`);
  });

  it('mentions the revoked earlier invitation in the link block only after a supersede', async () => {
    const user = userEvent.setup();
    vi.mocked(createInvitationAction).mockResolvedValueOnce(success).mockResolvedValueOnce(superseded);
    render(<InviteForm roles={['ADMIN', 'VIEWER']} />);
    await user.type(screen.getByLabelText(/Email/), 'a@example.com');
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    await screen.findByLabelText('Invitation link');
    expect(screen.queryByText(/earlier pending invitation/)).not.toBeInTheDocument();

    await user.type(screen.getByLabelText(/Email/), 'a@example.com');
    await user.click(screen.getByRole('button', { name: 'Create invitation' }));
    expect(await screen.findByText(/earlier pending invitation for this email was revoked/)).toBeInTheDocument();
  });
});
