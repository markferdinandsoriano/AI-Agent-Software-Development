import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Member, MemberRole } from '@aico/shared';
import { Table, TableBody } from '@aico/ui';
import { MemberRow } from './member-row';

vi.mock('@/lib/actions/members', () => ({ changeMemberRoleAction: vi.fn(), removeMemberAction: vi.fn() }));
vi.mock('sonner', () => ({ toast: { success: vi.fn() } }));

const member = (role: MemberRole): Member => ({
  id: '0190a000-0000-7000-8000-000000000010',
  userId: '0190a000-0000-7000-8000-000000000011',
  name: 'Grace',
  email: 'grace@example.com',
  role,
  joinedAt: '2026-10-09T00:00:00.000Z',
});

function renderRow(actorRole: MemberRole, target: MemberRole) {
  render(
    <Table>
      <TableBody>
        <MemberRow member={member(target)} actorRole={actorRole} isSelf={false} joined="Oct 9, 2026" />
      </TableBody>
    </Table>,
  );
}

describe('MemberRow permissions', () => {
  it('shows no controls to viewers', () => {
    renderRow('VIEWER', 'ADMIN');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('Admin')).toBeInTheDocument();
  });
  it('does not let admins touch owners', () => {
    renderRow('ADMIN', 'OWNER');
    expect(screen.queryByRole('combobox')).not.toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /remove/i })).not.toBeInTheDocument();
  });
  it('offers admins only admin and viewer', () => {
    renderRow('ADMIN', 'VIEWER');
    const options = screen.getAllByRole('option').map((option) => option.textContent);
    expect(options).toEqual(['Admin', 'Viewer']);
    expect(screen.getByRole('combobox', { name: 'Role for Grace' })).toHaveValue('VIEWER');
  });
  it('offers owners every role and a remove control', () => {
    renderRow('OWNER', 'VIEWER');
    expect(screen.getAllByRole('option')).toHaveLength(3);
    expect(screen.getByRole('button', { name: 'Remove Grace' })).toBeInTheDocument();
  });
});
