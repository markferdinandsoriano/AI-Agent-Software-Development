import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { OverviewStats } from '../../app/(app)/overview-stats';

const counts = { departments: 9, agents: 2, enabledAgents: 1, members: 3, pendingInvitations: 4 };

describe('OverviewStats', () => {
  it('gives admins destination-describing links including invitations', () => {
    render(<OverviewStats counts={counts} memberRole="ADMIN" />);
    expect(screen.getByRole('link', { name: 'View organization' })).toHaveAttribute('href', '/organization');
    expect(screen.getByRole('link', { name: 'View agents' })).toHaveAttribute('href', '/organization');
    expect(screen.getByText('1 enabled')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Manage members' })).toHaveAttribute('href', '/settings/members');
    expect(screen.getByRole('link', { name: 'Manage invitations' })).toHaveAttribute('href', '/settings/invitations');
  });

  it('shows viewers read-only member link and no invitations link', () => {
    render(<OverviewStats counts={counts} memberRole="VIEWER" />);
    expect(screen.getByRole('link', { name: 'View members' })).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /invitations/ })).not.toBeInTheDocument();
    expect(screen.getByText('Pending invitations')).toBeInTheDocument();
    expect(screen.getByText('4')).toBeInTheDocument();
  });
});
