import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn() }), usePathname: () => '/tasks', useSearchParams: () => new URLSearchParams() }));

const { BoardFilters } = await import('./board-filters');

describe('BoardFilters', () => {
  it('offers a role filter with every role in order, and clears all three filters', () => {
    const { rerender } = render(<BoardFilters projects={[]} agentGroups={[]} projectId="" agentId="" assigneeRole="" />);
    const role = screen.getByLabelText('Role');
    expect(within(role).getAllByRole('option').map((o) => o.textContent)).toEqual([
      'All roles',
      'CEO',
      'Business Analyst',
      'Product Manager',
      'UI/UX Designer',
      'Engineering Team Lead',
      'Frontend Developer',
      'Backend Developer',
      'Security Engineer',
      'QA Engineer',
    ]);
    expect(screen.queryByRole('link', { name: 'Clear filters' })).not.toBeInTheDocument();
    rerender(<BoardFilters projects={[]} agentGroups={[]} projectId="" agentId="" assigneeRole="FRONTEND" />);
    expect(screen.getByLabelText('Role')).toHaveValue('FRONTEND');
    expect(screen.getByRole('link', { name: 'Clear filters' })).toHaveAttribute('href', '/tasks');
  });
});
