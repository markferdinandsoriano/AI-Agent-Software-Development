import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { approvePlanAction, rejectPlanAction } from '@/lib/actions/approvals';
import { ApprovalActions } from './approval-actions';

vi.mock('@/lib/actions/approvals', () => ({ approvePlanAction: vi.fn(), rejectPlanAction: vi.fn() }));

const props = {
  approvalId: '0190a000-0000-7000-8000-0000000000aa',
  projectId: '0190a000-0000-7000-8000-0000000000bb',
  projectName: 'Spring launch',
  delegated: 2,
  nextApprovalId: null,
};

beforeEach(() => {
  vi.mocked(approvePlanAction).mockReset();
  vi.mocked(rejectPlanAction).mockReset();
});

describe('ApprovalActions', () => {
  it('names both actions with the project', () => {
    render(<ApprovalActions {...props} />);
    expect(screen.getByRole('button', { name: 'Approve plan for “Spring launch”' })).toHaveTextContent('Approve plan');
    expect(screen.getByRole('button', { name: 'Reject plan for “Spring launch”…' })).toHaveTextContent('Reject…');
  });

  it('focuses the pending heading after the last plan is approved', async () => {
    vi.mocked(approvePlanAction).mockResolvedValue({ status: 'success', message: '', announced: true });
    render(
      <>
        <h2 id="pending-heading" tabIndex={-1}>
          Waiting for a decision
        </h2>
        <ApprovalActions {...props} />
      </>,
    );
    await userEvent.setup().click(screen.getByRole('button', { name: /Approve plan/ }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Waiting for a decision' })).toHaveFocus());
  });

  it('shows an already-decided plan as a focused alert in the card', async () => {
    vi.mocked(approvePlanAction).mockResolvedValue({
      status: 'error',
      message: 'This plan was already decided, or its project was cancelled. The page has been refreshed.',
      fieldErrors: {},
      values: {},
    });
    render(<ApprovalActions {...props} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /Approve plan/ }));
    const alert = screen.getByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('already decided'));
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('opens the reject dialog on the reason field, counts characters, and keeps typed text after Escape', async () => {
    const user = userEvent.setup();
    render(<ApprovalActions {...props} />);
    const trigger = screen.getByRole('button', { name: /Reject plan for/ });
    await user.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Reject the plan for “Spring launch”?' });
    expect(dialog).toHaveAccessibleDescription(
      'Its 2 delegated tasks are cancelled and won’t run. The project finishes with the CEO’s plan as its record. You can’t undo this.',
    );
    const reason = within(dialog).getByLabelText(/^Reason/);
    expect(reason).toHaveFocus();
    expect(reason).not.toHaveAttribute('maxlength');
    await user.type(reason, 'Too broad.');
    expect(within(dialog).getByText('10 / 1,000 characters')).toBeInTheDocument();
    expect(reason).toHaveAccessibleDescription(/10 \/ 1,000 characters$/);
    expect(within(dialog).getByText('10 / 1,000 characters').closest('[aria-live]')).toBeNull();
    await user.keyboard('{Escape}');
    expect(trigger).toHaveFocus();
    await user.click(trigger);
    expect(screen.getByLabelText(/^Reason/)).toHaveValue('Too broad.');
    expect(within(screen.getByRole('dialog')).getByRole('button', { name: 'Keep reviewing' })).toBeInTheDocument();
  });

  it('marks an over-long reason and shows the field error from the server', async () => {
    vi.mocked(rejectPlanAction).mockResolvedValue({
      status: 'error',
      message: 'Check the highlighted fields and try again.',
      fieldErrors: { reason: ['Must be at most 1000 characters'] },
      values: {},
    });
    const user = userEvent.setup();
    render(<ApprovalActions {...props} />);
    await user.click(screen.getByRole('button', { name: /Reject plan for/ }));
    const reason = screen.getByLabelText(/^Reason/);
    await user.click(reason);
    await user.paste('x'.repeat(1001));
    expect(screen.getByText('1,001 / 1,000 characters — too long')).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Reject plan' }));
    // Generous waits: under full-suite load the action's commit, and the focus effect after it, can take over a second.
    await waitFor(() => expect(screen.getByLabelText(/^Reason/)).toHaveAccessibleDescription(/Must be at most 1000 characters/), { timeout: 5_000 });
    await waitFor(() => expect(screen.getByLabelText(/^Reason/)).toHaveFocus(), { timeout: 5_000 });
  }, 20_000);
});
