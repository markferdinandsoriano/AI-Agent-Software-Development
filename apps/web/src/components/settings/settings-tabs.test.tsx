import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { SettingsTabs } from './settings-tabs';

vi.mock('next/navigation', () => ({ usePathname: () => '/settings/scheduling' }));

describe('SettingsTabs', () => {
  it('wraps the eight tabs instead of scrolling sideways, and marks the current one (SC 1.4.10)', () => {
    render(<SettingsTabs canManage />);
    const nav = screen.getByRole('navigation', { name: 'Settings' });
    const list = within(nav).getByRole('list');
    expect(list).toHaveClass('flex-wrap');
    expect(list.className).not.toMatch(/overflow-x/);
    const links = within(list).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Members', 'Invitations', 'Audit log', 'Plans', 'Quality', 'Release', 'Scheduling', 'Integrations']);
    expect(within(list).getByRole('link', { name: 'Scheduling' })).toHaveAttribute('aria-current', 'page');
    expect(links.filter((link) => link.hasAttribute('aria-current'))).toHaveLength(1);
  });

  it('hides Invitations from Viewers', () => {
    render(<SettingsTabs canManage={false} />);
    expect(screen.queryByRole('link', { name: 'Invitations' })).not.toBeInTheDocument();
    expect(screen.getAllByRole('link')).toHaveLength(7);
  });
});
