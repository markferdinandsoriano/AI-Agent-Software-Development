import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { PlanApprovalForm } from './plan-approval';

vi.mock('@/lib/actions/organization-settings', () => ({ updatePlanApprovalAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

describe('PlanApprovalForm (Phase 7 ux §5.2)', () => {
  it('toggles the explicit field and explains what switching off means, with no money language', async () => {
    const user = userEvent.setup();
    const { container } = render(<PlanApprovalForm requirePlanApproval />);
    const toggle = screen.getByRole('switch', { name: 'Require approval before delegated tasks run' });
    expect(toggle).toBeChecked();
    expect(toggle).toHaveAccessibleDescription(/the CEO’s plan and the Engineering Lead’s technical plan wait on the Approvals page/);
    expect(container.querySelector('input[name="requirePlanApproval"]')).toHaveValue('on');
    expect(screen.queryByText(/start as soon as they’re planned/)).not.toBeInTheDocument();
    await user.click(toggle);
    expect(container.querySelector('input[name="requirePlanApproval"]')).toHaveValue('off');
    expect(screen.getByText('Delegated tasks will start as soon as they’re planned, and each one uses your AI subscriptions.')).toBeInTheDocument();
    expect(container).not.toHaveTextContent(/paid|limit|\$/);
    expect(screen.getByRole('button', { name: 'Save' })).toBeInTheDocument();
  });
});
