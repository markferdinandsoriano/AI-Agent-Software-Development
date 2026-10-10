import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ usePathname: () => '/organization/agents/123' }));

const { SidebarNav } = await import('./sidebar-nav');

describe('SidebarNav', () => {
  it('marks the current section and labels upcoming phases', () => {
    render(<SidebarNav />);
    expect(screen.getByRole('link', { name: /Organization/ })).toHaveAttribute('aria-current', 'page');
    expect(screen.getByRole('link', { name: /Company Overview/ })).not.toHaveAttribute('aria-current');
    expect(screen.getByRole('link', { name: /^Projects, available in Phase 2$/ })).toBeInTheDocument();
  });
});
