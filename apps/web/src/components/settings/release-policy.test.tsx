import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_RELEASE_POLICY } from '@aico/shared';
import { freezeAction, saveReleasePolicyAction, saveWindowsAction } from '@/lib/actions/release-settings';
import { FreezeForm, ReleasePolicyForm, WindowsForm } from './release-policy';
import { ReleasePolicyView, WindowsView } from './release-policy-view';
import { SchedulingForm } from './scheduling';

vi.mock('@/lib/actions/release-settings', () => ({
  freezeAction: vi.fn(),
  liftFreezeAction: vi.fn(),
  saveReleasePolicyAction: vi.fn(),
  saveWindowsAction: vi.fn(),
  saveSchedulingAction: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

beforeEach(() => {
  vi.mocked(freezeAction).mockReset();
  vi.mocked(saveReleasePolicyAction).mockReset();
  vi.mocked(saveWindowsAction).mockReset();
});

describe('Release settings (Phase 6 ux §14)', () => {
  it('freezes with a reason and shows the field error from the action', async () => {
    vi.mocked(freezeAction).mockResolvedValue({ status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors: { reason: ['Required: say why, so members know when it ends.'] }, values: {} });
    const user = userEvent.setup();
    render(<FreezeForm />);
    await user.click(screen.getByRole('button', { name: 'Freeze production deploys' }));
    expect(await screen.findByText('Required: say why, so members know when it ends.')).toBeInTheDocument();
    expect(screen.getByLabelText(/^Reason/)).toHaveFocus();
    expect(screen.getByText('0 / 300 characters')).toBeInTheDocument();
  });

  it('says the freeze reason is too long in text, not only in colour', async () => {
    const user = userEvent.setup();
    render(<FreezeForm />);
    const reason = screen.getByLabelText(/^Reason/);
    await user.click(reason);
    await user.paste('x'.repeat(301));
    expect(screen.getByText('301 / 300 characters — too long')).toBeInTheDocument();
    expect(reason).toHaveAccessibleDescription(/301 \/ 300 characters — too long/);
  });

  it('describes the separation-of-duties switch with its extra line when only one member can approve', () => {
    render(<ReleasePolicyForm policy={{ ...DEFAULT_RELEASE_POLICY, separationOfDuties: true }} singleApprover />);
    expect(screen.getByRole('switch', { name: 'Separation of duties' })).toHaveAccessibleDescription(/Only one member can approve now; see the note below\.$/);
  });

  it('offers the production approval mode as radios with hints, and the off lines', async () => {
    const user = userEvent.setup();
    render(<ReleasePolicyForm policy={DEFAULT_RELEASE_POLICY} singleApprover={false} />);
    const group = screen.getByRole('group', { name: 'Production approval' });
    const recommended = within(group).getByRole('radio', { name: 'When a risk was accepted (recommended)' });
    expect(recommended).toBeChecked();
    expect(recommended).toHaveAccessibleDescription(/Production waits for a decision only when/);
    const security = screen.getByRole('switch', { name: 'Security release review' });
    expect(security).toHaveAccessibleDescription('A Security agent reviews the whole app at the release commit. Each review is a model run on your AI subscription.');
    await user.click(security);
    expect(screen.getByText('Releases reach production without a security review of the whole app.')).toBeInTheDocument();
    // The off consequence is part of the switch's description while it applies (a11y finding 3).
    expect(security).toHaveAccessibleDescription(
      'A Security agent reviews the whole app at the release commit. Each review is a model run on your AI subscription. Releases reach production without a security review of the whole app.',
    );
    expect(screen.getByText('Health checks, platform checks and smoke tests always run on staging. They can’t be turned off.')).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Fix rounds per release' })).toHaveValue('1');
  });

  it('adds and removes window rows, moving focus to the row’s Monday box and announcing it', async () => {
    const user = userEvent.setup();
    render(
      <>
        <div data-testid="polite-announcer" />
        <WindowsForm windows={[{ days: ['mon'], start: '22:00', end: '02:00' }]} />
      </>,
    );
    expect(screen.getByRole('group', { name: 'Window 1' })).toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Add a window' }));
    expect(screen.getByRole('group', { name: 'Window 2' })).toBeInTheDocument();
    await vi.waitFor(() => expect(within(screen.getByRole('group', { name: 'Window 2' })).getByRole('checkbox', { name: 'Monday' })).toHaveFocus());
    await user.click(screen.getByRole('button', { name: 'Remove window 1' }));
    expect(screen.queryByRole('group', { name: 'Window 2' })).not.toBeInTheDocument();
    await user.click(screen.getByRole('button', { name: 'Remove window 1' }));
    expect(screen.getByText('No windows: production deploys may start at any time.')).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Add a window' })).toHaveFocus());
  });

  it('reads the policy and windows as text for admins and viewers', () => {
    render(
      <>
        <ReleasePolicyView policy={DEFAULT_RELEASE_POLICY} />
        <WindowsView windows={[]} />
      </>,
    );
    expect(screen.getByText('When a risk was accepted')).toBeInTheDocument();
    expect(screen.getByText('Only the owner can change the release policy.')).toBeInTheDocument();
    expect(screen.getByText('Any time (no windows).')).toBeInTheDocument();
    expect(screen.queryByRole('textbox')).not.toBeInTheDocument();
  });

  it('offers scheduling caps as native selects with the defaults named', () => {
    render(<SchedulingForm perProject={2} organization={null} />);
    expect(screen.getByRole('combobox', { name: 'Agent runs at a time per project' })).toHaveValue('2');
    expect(screen.getByRole('option', { name: '2 (default)' })).toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Agent runs at a time for the organization' })).toHaveValue('');
    expect(screen.getByRole('option', { name: 'Default (half of the worker’s slots, rounded up)' })).toBeInTheDocument();
    expect(screen.queryByRole('option', { name: /No limit/ })).not.toBeInTheDocument();
    expect(screen.getByRole('combobox', { name: 'Agent runs at a time for the organization' })).toHaveAccessibleDescription(/at most half of the worker’s agent-run slots, rounded up/);
  });
});
