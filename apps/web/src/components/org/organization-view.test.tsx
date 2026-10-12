import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Department } from '@aico/shared';
import { cancelMainFocus, hasPendingMainFocus } from './focus-after-delete';
import { deleteDepartmentAction } from '@/lib/actions/departments';
import { OrganizationView } from './organization-view';

vi.mock('@/lib/actions/departments', () => ({
  deleteDepartmentAction: vi.fn(async () => ({ status: 'success', message: 'Department deleted.' })),
  saveDepartmentAction: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const at = '2026-10-09T00:00:00.000Z';
const dept = (id: string, name: string, parentDepartmentId: string | null = null, agentCount = 0): Department => ({
  id,
  name,
  parentDepartmentId,
  description: null,
  agentCount,
  archivedAgentCount: 0,
  createdAt: at,
  updatedAt: at,
});
const departments = [dept('eng', 'Engineering'), dept('fe', 'Frontend', 'eng'), dept('ops', 'Ops')];
const agents = [{ id: 'a1', name: 'Ada', role: 'QA' as const, model: 'claude-haiku-5-5', enabled: true, suspended: false, departmentId: 'ops' }];

describe('OrganizationView', () => {
  beforeEach(() => {
    cancelMainFocus();
  });

  it('shows Suspended instead of Disabled for an agent suspended by a budget limit', async () => {
    const user = userEvent.setup();
    const suspended = [{ ...agents[0]!, enabled: false, suspended: true }];
    render(<OrganizationView departments={departments} agents={suspended} canManage={false} />);
    await user.click(screen.getByRole('treeitem', { name: 'Ops, 1 agent' }));
    expect(screen.getByText('Suspended')).toBeInTheDocument();
    expect(screen.queryByText('Disabled')).not.toBeInTheDocument();
  });

  it('announces selection changes but not the initial selection', async () => {
    const user = userEvent.setup();
    render(<OrganizationView departments={departments} agents={agents} canManage={false} />);
    const live = screen.getAllByRole('status')[0]!;
    expect(live).toHaveTextContent('');
    await user.click(screen.getByRole('treeitem', { name: 'Ops, 1 agent' }));
    expect(live).toHaveTextContent('Showing Ops, 1 agent');
  });

  it('after deleting a sub-department selects its parent and focuses that tree item', async () => {
    const user = userEvent.setup();
    render(<OrganizationView departments={departments} agents={agents} canManage />);
    await user.click(screen.getByRole('treeitem', { name: 'Frontend, 0 agents' }));
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete department' }));
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    const parent = screen.getByRole('treeitem', { name: 'Engineering, 0 agents' });
    await vi.waitFor(() => expect(parent).toHaveFocus());
    expect(parent).toHaveAttribute('aria-selected', 'true');
    expect(hasPendingMainFocus()).toBe(false);
  });

  it('leaves a main-focus request pending when the view unmounts mid-delete (last department)', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<OrganizationView departments={[dept('only', 'Solo')]} agents={[]} canManage />);
    vi.mocked(deleteDepartmentAction).mockImplementationOnce(async () => {
      unmount(); // the revalidated page swaps to the empty state before any effect runs
      return { status: 'success', message: 'Department deleted.' };
    });
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(within(screen.getByRole('dialog')).getByRole('button', { name: 'Delete department' }));
    await vi.waitFor(() => expect(hasPendingMainFocus()).toBe(true));
  });
});
