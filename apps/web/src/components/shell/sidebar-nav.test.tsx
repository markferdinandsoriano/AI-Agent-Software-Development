import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/organization/agents/123' }));

const { SidebarNav } = await import('./sidebar-nav');

describe('SidebarNav', () => {
  it('marks the current section and labels upcoming phases', () => {
    render(<SidebarNav />);
    expect(screen.getByRole('link', { name: /Organization/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /Company Overview/ })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: /^Projects$/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Task Board$/ })).toHaveAttribute('href', '/tasks');
    expect(screen.getByRole('link', { name: /^MCP Servers$/ })).toHaveAttribute('href', '/mcp');
    const links = screen.getAllByRole('link').map((link) => link.textContent);
    expect(links.indexOf('MCP Servers')).toBe(links.indexOf('Task Board') + 1);
    expect(screen.getByRole('link', { name: /^Agent Conversations$/ })).toHaveAttribute('href', '/conversations');
    expect(screen.getByRole('link', { name: /^Approvals$/ })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Artifacts$/ })).toHaveAttribute('href', '/artifacts');
    expect(screen.queryByText('Phase 3')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: /^Repositories$/ })).toHaveAttribute('href', '/repositories');
    expect(screen.queryByText('Phase 4')).not.toBeInTheDocument();
  });

  it('shows the pending approvals count with a spoken name, and nothing at zero or when unknown', () => {
    const { rerender } = render(<SidebarNav pendingApprovals={2} />);
    const link = screen.getByRole('link', { name: 'Approvals, 2 pending' });
    expect(link).toHaveTextContent('Approvals2');
    rerender(<SidebarNav pendingApprovals={150} />);
    expect(screen.getByRole('link', { name: 'Approvals, more than 99 pending' })).toHaveTextContent('99+');
    rerender(<SidebarNav pendingApprovals={0} />);
    expect(screen.getByRole('link', { name: /^Approvals$/ })).toHaveTextContent(/^Approvals$/);
    rerender(<SidebarNav pendingApprovals={null} />);
    expect(screen.getByRole('link', { name: /^Approvals$/ })).toHaveTextContent(/^Approvals$/);
  });
});
