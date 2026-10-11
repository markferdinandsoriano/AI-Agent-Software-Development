import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { archiveAgentAction } from '@/lib/actions/agents';
import { ArchiveAgentDialog } from './archive-agent-dialog';

vi.mock('@/lib/actions/agents', () => ({
  archiveAgentAction: vi.fn(async () => ({ status: 'error', message: 'Agent not found', fieldErrors: {}, values: {} })),
}));

const agentId = '0190a000-0000-7000-8000-0000000000aa';

describe('ArchiveAgentDialog', () => {
  it('explains what archiving keeps and focuses Cancel first', async () => {
    const user = userEvent.setup();
    render(<ArchiveAgentDialog agentId={agentId} agentName="Ada" isCeo={false} />);
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    const dialog = screen.getByRole('dialog', { name: 'Archive Ada?' });
    expect(dialog).toHaveAccessibleDescription(
      'It stops receiving tasks and leaves the organization chart. Its configuration history and past runs are kept. You can’t undo this in this version.',
    );
    expect(screen.queryByText(/New projects can’t start/)).not.toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveFocus();
  });

  it('warns that projects need a CEO when archiving the CEO', async () => {
    const user = userEvent.setup();
    render(<ArchiveAgentDialog agentId={agentId} agentName="Boss" isCeo />);
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    expect(screen.getByText('New projects can’t start until another CEO agent is registered.')).toBeInTheDocument();
  });

  it('submits the agent id and keeps the dialog open with the error', async () => {
    const user = userEvent.setup();
    render(<ArchiveAgentDialog agentId={agentId} agentName="Ada" isCeo={false} />);
    await user.click(screen.getByRole('button', { name: 'Archive' }));
    await user.click(screen.getByRole('button', { name: 'Archive agent' }));
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('Agent not found'));
    const submitted = vi.mocked(archiveAgentAction).mock.calls[0]?.[1];
    expect(submitted?.get('agentId')).toBe(agentId);
    expect(screen.getByRole('dialog', { name: 'Archive Ada?' })).toBeInTheDocument();
    await vi.waitFor(() => expect(screen.getByRole('alert')).toHaveFocus());
  });
});
