import { act, render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelProjectAction, pauseProjectAction } from '@/lib/actions/controls';
import { ba, project, run, task } from '../../../test/project-fixtures';
import { ProjectControls } from './project-controls';
import { StatusBanner } from './status-banner';

vi.mock('@/lib/actions/controls', () => ({ pauseProjectAction: vi.fn(), resumeProjectAction: vi.fn(), cancelProjectAction: vi.fn() }));

const at = '2026-10-10T10:30:00.000Z';
const person = { id: '0190a000-0000-7000-8000-00000000beef', name: 'Olive Owner' };

beforeEach(() => {
  vi.mocked(pauseProjectAction).mockReset();
  vi.mocked(cancelProjectAction).mockReset();
});

describe('StatusBanner', () => {
  const note = () => screen.getByRole('note');

  it('explains a pause by a person, with the next step for each role', () => {
    const paused = project({ status: 'paused', pausedAt: at, pausedBy: person, pausedReason: 'owner' });
    const { unmount } = render(<StatusBanner project={paused} manage />);
    expect(note()).toHaveTextContent('Paused');
    expect(note()).toHaveTextContent(
      'Paused Oct 10, 2026, 10:30 AM UTC by Olive Owner. No new runs start. A run that was already in progress finishes and its result is kept. Resume to continue.',
    );
    expect(note()).toHaveAttribute('tabindex', '-1');
    expect(note()).toHaveAttribute('id', 'project-status-banner');
    unmount();
    render(<StatusBanner project={{ ...paused, pausedBy: null, pausedAt: null, pausedReason: null }} manage={false} />);
    expect(note()).toHaveTextContent(/^Warning:PausedNo new runs start\. .* An owner or admin can resume it\.$/);
  });

  it('labels a legacy pause by the removed organization limit, with no link to a limit (Phase 7 ux §8.6)', () => {
    const { unmount } = render(<StatusBanner project={project({ status: 'paused', pausedAt: at, pausedReason: 'org_budget_exceeded' })} manage />);
    expect(note()).toHaveTextContent('Paused by the removed daily cost limit');
    expect(note()).toHaveTextContent(
      'when the organization reached its daily cost limit. Dollar limits no longer exist, so nothing stops this project now: resume it when you’re ready.',
    );
    expect(within(note()).queryByRole('link')).not.toBeInTheDocument();
    unmount();
    render(<StatusBanner project={project({ status: 'paused', pausedAt: at, pausedReason: 'org_budget_exceeded' })} manage={false} />);
    expect(note()).toHaveTextContent('An owner or admin can resume it.');
  });

  it('adds the waiting plan to a paused project', () => {
    const approvalId = '0190a000-0000-7000-8000-00000000aaaa';
    render(<StatusBanner project={project({ status: 'paused', pendingApprovalId: approvalId, tasks: [task({ status: 'awaiting_approval' })] })} manage={false} />);
    expect(note()).toHaveTextContent('A plan is also waiting for approval; approved tasks start when the project is resumed.');
    expect(within(note()).getByRole('link', { name: 'View the plan' })).toHaveAttribute('href', `/approvals#approval-${approvalId}`);
  });

  it('shows cancelling and cancelled, mentioning an unknown stopped-call cost only when there is one', () => {
    const { rerender } = render(<StatusBanner project={project({ status: 'cancelling' })} manage />);
    expect(note()).toHaveTextContent('Cancelling…');
    expect(note()).toHaveTextContent('The run in progress is being stopped.');
    const root = task({ status: 'cancelled' });
    const cancelled = project({ status: 'cancelled', cancelledAt: at, cancelledBy: person, tasks: [root] });
    rerender(<StatusBanner project={cancelled} manage />);
    expect(note()).toHaveTextContent('Cancelled Oct 10, 2026, 10:30 AM UTC by Olive Owner. No task in this project will run again.');
    expect(note()).not.toHaveTextContent('stopped mid-way');
    rerender(
      <StatusBanner
        project={{ ...cancelled, runs: [run(root.id, { status: 'cancelled', failureCategory: 'cancelled_by_owner', costUnknown: true })] }}
        manage
      />,
    );
    expect(note()).toHaveTextContent('If a model call was stopped mid-way, its cost isn’t known and isn’t included.');
  });

  it('announces a plan waiting for approval on an active project, and nothing otherwise', () => {
    const tasks = [task({ status: 'succeeded' }), task({ status: 'awaiting_approval', assignee: ba }), task({ status: 'awaiting_approval', assignee: ba })];
    const { rerender } = render(<StatusBanner project={project({ tasks })} manage />);
    expect(note()).toHaveTextContent('Plan waiting for approval');
    expect(note()).toHaveTextContent('The CEO’s plan delegates 2 tasks. They don’t run until an owner or admin approves the plan.');
    expect(within(note()).getByRole('link', { name: 'Review the plan' })).toHaveAttribute('href', '/approvals');
    rerender(<StatusBanner project={project({ status: 'completed' })} manage />);
    expect(screen.queryByRole('note')).not.toBeInTheDocument();
  });
});

describe('ProjectControls', () => {
  const props = { projectId: '0190a000-0000-7000-8000-0000000000aa', projectName: 'Launch plan', running: true, awaiting: true };

  it('shows Pause and Cancel for an active project, Resume for a paused one, and nothing otherwise', () => {
    const { rerender } = render(<ProjectControls {...props} status="active" />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Pause', 'Cancel project…']);
    rerender(<ProjectControls {...props} status="paused" />);
    expect(screen.getAllByRole('button').map((b) => b.textContent)).toEqual(['Resume', 'Cancel project…']);
    for (const status of ['cancelling', 'cancelled', 'completed', 'failed']) {
      rerender(<ProjectControls {...props} status={status} />);
      expect(screen.queryAllByRole('button')).toHaveLength(0);
    }
  });

  it('moves focus to Resume after a successful pause', async () => {
    vi.mocked(pauseProjectAction).mockResolvedValue({ status: 'success', message: '', announced: true });
    const { rerender } = render(<ProjectControls {...props} status="active" />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pause' }));
    rerender(<ProjectControls {...props} status="paused" />);
    await waitFor(() => expect(screen.getByRole('button', { name: 'Resume' })).toHaveFocus());
  });

  it('shows a refused pause under the actions and focuses it', async () => {
    vi.mocked(pauseProjectAction).mockResolvedValue({
      status: 'error',
      message: 'This project can’t be paused because it’s cancelled. The page has been refreshed.',
      fieldErrors: {},
      values: {},
    });
    render(<ProjectControls {...props} status="active" />);
    await userEvent.setup().click(screen.getByRole('button', { name: 'Pause' }));
    const alert = await screen.findByText('This project can’t be paused because it’s cancelled. The page has been refreshed.');
    await waitFor(() => expect(alert.closest('[role="alert"]')).toHaveFocus());
  });

  it('confirms a cancel in a dialog that opens on the safe choice and returns focus on Escape', async () => {
    const user = userEvent.setup();
    render(<ProjectControls {...props} status="active" />);
    const trigger = screen.getByRole('button', { name: 'Cancel project…' });
    await user.click(trigger);
    const dialog = screen.getByRole('dialog', { name: 'Cancel “Launch plan”?' });
    expect(dialog).toHaveAccessibleDescription(
      'The run in progress is stopped and no other task in this project runs. Results and costs recorded so far are kept. You can’t undo this.',
    );
    expect(dialog).toHaveTextContent('If a call is stopped mid-way, its cost isn’t reported by the model provider');
    expect(dialog).toHaveTextContent('The plan waiting for approval is withdrawn.');
    expect(within(dialog).getByRole('button', { name: 'Keep project' })).toHaveFocus();
    await user.keyboard('{Escape}');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
    expect(trigger).toHaveFocus();
  });

  it('keeps the dialog open with the error focused when the cancel is refused', async () => {
    vi.mocked(cancelProjectAction).mockResolvedValue({
      status: 'error',
      message: 'This project has already finished, so it can’t be cancelled. The page has been refreshed.',
      fieldErrors: {},
      values: {},
    });
    const user = userEvent.setup();
    render(<ProjectControls {...props} status="active" />);
    await user.click(screen.getByRole('button', { name: 'Cancel project…' }));
    await user.click(screen.getByRole('button', { name: 'Cancel project' }));
    const dialog = screen.getByRole('dialog');
    const alert = within(dialog).getByRole('alert');
    await waitFor(() => expect(alert).toHaveTextContent('already finished'));
    expect(alert).toHaveFocus();
  });

  it('closes the dialog after a cancel and focuses the status banner', async () => {
    vi.mocked(cancelProjectAction).mockResolvedValue({ status: 'success', message: '', announced: true });
    const user = userEvent.setup();
    const { rerender } = render(
      <>
        <ProjectControls {...props} status="active" />
        <StatusBanner project={project({ status: 'active' })} manage />
      </>,
    );
    await user.click(screen.getByRole('button', { name: 'Cancel project…' }));
    await user.click(screen.getByRole('button', { name: 'Cancel project' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await act(async () => {
      rerender(
        <>
          <ProjectControls {...props} status="cancelling" />
          <StatusBanner project={project({ status: 'cancelling' })} manage />
        </>,
      );
    });
    await waitFor(() => expect(screen.getByRole('note')).toHaveFocus());
  });
});
