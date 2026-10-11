import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { NotYetActive } from './not-yet-active';

describe('NotYetActive', () => {
  it('names the phase label and lists each inactive item', () => {
    render(
      <NotYetActive title="Company-wide agent activity" phase="2B" description="Arrives later." items={['Running agents']}>
        <a href="/projects">View projects</a>
      </NotYetActive>,
    );
    expect(screen.getByRole('region', { name: 'Company-wide agent activity' })).toBeInTheDocument();
    expect(screen.getByText('Available in Phase 2B')).toBeInTheDocument();
    expect(screen.getByText('Running agents: not yet active')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'View projects' })).toHaveAttribute('href', '/projects');
  });
});
