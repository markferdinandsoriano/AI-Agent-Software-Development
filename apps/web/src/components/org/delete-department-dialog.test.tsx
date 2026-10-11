import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Department } from '@aico/shared';
import { deleteDepartmentAction } from '@/lib/actions/departments';
import { DeleteDepartmentDialog } from './delete-department-dialog';

vi.mock('@/lib/actions/departments', () => ({
  deleteDepartmentAction: vi.fn(async () => ({ status: 'success', message: 'Department deleted.' })),
  saveDepartmentAction: vi.fn(),
}));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const at = '2026-10-09T00:00:00.000Z';
const department: Department = { id: '6f1d3a52-79c1-4c52-9d3e-0e8f4c8a1b11', name: 'Engineering', parentDepartmentId: null, description: null, agentCount: 0, archivedAgentCount: 0, createdAt: at, updatedAt: at };

beforeEach(() => {
  vi.mocked(deleteDepartmentAction).mockClear();
});

describe('DeleteDepartmentDialog', () => {
  it('explains why a blocked delete is unavailable and never submits it', async () => {
    const user = userEvent.setup();
    render(<DeleteDepartmentDialog department={department} blockedReason="This department still has 2 agents." />);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    const dialog = screen.getByRole('dialog', { name: 'Delete Engineering?' });
    expect(dialog).toHaveAccessibleDescription('This department still has 2 agents.');
    const confirm = screen.getByRole('button', { name: 'Delete department' });
    expect(confirm).toHaveAttribute('aria-disabled', 'true');
    expect(confirm).toHaveAccessibleDescription('This department still has 2 agents.');
    await user.click(confirm);
    confirm.focus();
    await user.keyboard('{Enter}');
    expect(deleteDepartmentAction).not.toHaveBeenCalled();
  });

  it('submits the department id when allowed and closes the dialog', async () => {
    const user = userEvent.setup();
    render(<DeleteDepartmentDialog department={department} blockedReason={null} />);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete department' }));
    expect(deleteDepartmentAction).toHaveBeenCalledTimes(1);
    expect(vi.mocked(deleteDepartmentAction).mock.calls[0]?.[1].get('departmentId')).toBe(department.id);
    await vi.waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await vi.waitFor(() => expect(screen.getByRole('button', { name: 'Delete' })).toHaveFocus());
  });

  it('reports the department that was deleted even if props change before the result lands', async () => {
    const user = userEvent.setup();
    let release: () => void = () => {};
    vi.mocked(deleteDepartmentAction).mockImplementationOnce(
      () => new Promise((resolve) => { release = () => resolve({ status: 'success', message: 'Department deleted.' }); }),
    );
    const onDeleted = vi.fn();
    const other = { ...department, id: '7f1d3a52-79c1-4c52-9d3e-0e8f4c8a1b22', name: 'Ops' };
    const { rerender } = render(<DeleteDepartmentDialog department={department} blockedReason={null} onDeleted={onDeleted} />);
    await user.click(screen.getByRole('button', { name: 'Delete' }));
    await user.click(screen.getByRole('button', { name: 'Delete department' }));
    rerender(<DeleteDepartmentDialog department={other} blockedReason={null} onDeleted={onDeleted} />);
    release();
    await vi.waitFor(() => expect(onDeleted).toHaveBeenCalledTimes(1));
    expect(onDeleted).toHaveBeenCalledWith(department);
  });
});
