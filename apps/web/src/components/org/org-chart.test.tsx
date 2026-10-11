import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import type { Department } from '@aico/shared';
import { buildDepartmentTree } from '@/lib/org-tree';
import { OrgChart } from './org-chart';

const at = '2026-10-09T00:00:00.000Z';
const dept = (id: string, name: string, parentDepartmentId: string | null = null): Department => ({
  id,
  name,
  parentDepartmentId,
  description: null,
  agentCount: 0,
  archivedAgentCount: 0,
  createdAt: at,
  updatedAt: at,
});
const nodes = buildDepartmentTree([dept('eng', 'Engineering'), dept('fe', 'Frontend', 'eng'), dept('ops', 'Ops')], []);

describe('OrgChart', () => {
  it('supports arrow-key navigation, collapse and selection', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<OrgChart nodes={nodes} selectedId="eng" onSelect={onSelect} />);

    const engineering = screen.getByRole('treeitem', { name: /Engineering/ });
    expect(screen.getByRole('tree', { name: 'Departments' })).toBeInTheDocument();
    expect(engineering).toHaveAttribute('aria-expanded', 'true');
    expect(engineering).toHaveAttribute('aria-selected', 'true');
    expect(engineering).toHaveAttribute('tabindex', '0');

    engineering.focus();
    await user.keyboard('{ArrowDown}');
    expect(screen.getByRole('treeitem', { name: /Frontend/ })).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(engineering).toHaveFocus();
    await user.keyboard('{ArrowLeft}');
    expect(engineering).toHaveAttribute('aria-expanded', 'false');
    expect(screen.queryByRole('treeitem', { name: /Frontend/ })).not.toBeInTheDocument();
    await user.keyboard('{End}');
    expect(screen.getByRole('treeitem', { name: /Ops/ })).toHaveFocus();
    await user.keyboard('{Enter}');
    expect(onSelect).toHaveBeenCalledWith('ops');
  });
});

describe('OrgChart semantics', () => {
  const deep = buildDepartmentTree(
    [dept('eng', 'Engineering'), dept('fe', 'Frontend', 'eng'), dept('ui', 'Design Systems', 'fe'), dept('ops', 'Ops')],
    [],
  );

  it('exposes level, expansion and selection, and names items without their subtree', () => {
    render(<OrgChart nodes={deep} selectedId="fe" onSelect={() => {}} />);
    const ui = screen.getByRole('treeitem', { name: 'Design Systems, 0 agents' });
    expect(ui).toHaveAttribute('aria-level', '3');
    expect(ui).not.toHaveAttribute('aria-expanded');
    expect(screen.getByRole('treeitem', { name: 'Ops, 0 agents' })).toHaveAttribute('aria-selected', 'false');
    expect(screen.getByRole('treeitem', { name: 'Frontend, 0 agents' })).toHaveAttribute('aria-selected', 'true');
  });

  it('contains no interactive descendants and keeps one tab stop', () => {
    const { container } = render(<OrgChart nodes={deep} selectedId="eng" onSelect={() => {}} />);
    expect(container.querySelectorAll('button, a, input, select, textarea, [tabindex="0"]:not([role="treeitem"])')).toHaveLength(0);
    expect(container.querySelectorAll('[role="treeitem"][tabindex="0"]')).toHaveLength(1);
    expect(container.querySelectorAll('[role="treeitem"][tabindex="-1"]')).toHaveLength(3);
  });

  it('handles ArrowUp, Home, ArrowRight and Space', async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<OrgChart nodes={deep} selectedId="eng" onSelect={onSelect} />);
    screen.getByRole('treeitem', { name: /Engineering/ }).focus();
    await user.keyboard('{ArrowRight}');
    expect(screen.getByRole('treeitem', { name: /^Frontend/ })).toHaveFocus();
    await user.keyboard('{ArrowUp}');
    expect(screen.getByRole('treeitem', { name: /^Engineering/ })).toHaveFocus();
    await user.keyboard('{End}{Home}');
    expect(screen.getByRole('treeitem', { name: /^Engineering/ })).toHaveFocus();
    await user.keyboard('{ArrowRight}{ArrowRight}');
    expect(screen.getByRole('treeitem', { name: /^Design Systems/ })).toHaveFocus();
    await user.keyboard(' ');
    expect(onSelect).toHaveBeenCalledWith('ui');
  });

  it('collapses from a pointer click on the chevron and keeps focus on that item', async () => {
    const user = userEvent.setup();
    const { container } = render(<OrgChart nodes={deep} selectedId="eng" onSelect={() => {}} />);
    await user.click(container.querySelector('[data-chevron]')!);
    expect(screen.getByRole('treeitem', { name: /^Engineering/ })).toHaveAttribute('aria-expanded', 'false');
    expect(screen.getByRole('treeitem', { name: /^Engineering/ })).toHaveFocus();
  });

  it('shows departments added after mount expanded, and honours focus requests', () => {
    const { rerender } = render(<OrgChart nodes={deep} selectedId="eng" onSelect={() => {}} />);
    const grown = buildDepartmentTree(
      [dept('eng', 'Engineering'), dept('ops', 'Ops'), dept('new', 'Research'), dept('kid', 'Labs', 'new')],
      [],
    );
    rerender(<OrgChart nodes={grown} selectedId="eng" onSelect={() => {}} />);
    expect(screen.getByRole('treeitem', { name: /^Research/ })).toHaveAttribute('aria-expanded', 'true');
    expect(screen.getByRole('treeitem', { name: /^Labs/ })).toBeInTheDocument();
    rerender(<OrgChart nodes={grown} selectedId="eng" onSelect={() => {}} focusRequest={{ id: 'ops', nonce: 1 }} />);
    expect(screen.getByRole('treeitem', { name: /^Ops/ })).toHaveFocus();
  });
});
