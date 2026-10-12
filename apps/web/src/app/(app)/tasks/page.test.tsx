import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { MemberRole } from '@aico/shared';
import { loadBoard } from '@/lib/data/live-pages';
import TaskBoardPage from './page';

vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), usePathname: () => '/tasks', useSearchParams: () => new URLSearchParams() }));
vi.mock('@/lib/session', () => ({ getMe: vi.fn(async () => me) }));
vi.mock('@/lib/data/live-pages', () => ({ loadBoard: vi.fn(), getProjectOptions: vi.fn(async () => ({ ok: true, data: { items: [] } })) }));
vi.mock('@/lib/data/organization', () => ({
  loadAllAgents: vi.fn(async () => ({ ok: true, data: { agents: [] } })),
  getOrganizationSettings: vi.fn(async () => ({ ok: false, error: { status: 500, code: 'INTERNAL', message: 'x' } })),
}));
vi.mock('@/components/live/live-region', () => ({ LiveRegion: () => null }));
vi.mock('@/components/live/live-line', () => ({ LiveLine: () => null }));

let me: unknown;
const as = (role: MemberRole) => {
  me = { ok: true, data: { user: { id: 'u' }, activeOrganization: { role } } };
};
const zero = { pending: 0, awaiting_approval: 0, queued: 0, running: 0, succeeded: 0, failed: 0, blocked: 0, cancelled: 0 };
const columns = { pending: [], queued: [], running: [], awaiting: [], blocked: [], done: [], failed: [] };

async function renderPage(counts = zero) {
  vi.mocked(loadBoard).mockResolvedValue({ ok: true, data: { columns, counts }, sessionToken: null } as never);
  render(await TaskBoardPage({ searchParams: Promise.resolve({}) }));
}

beforeEach(() => {
  vi.mocked(loadBoard).mockReset();
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: true, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});

describe('Task Board entry points (MCP UX §7)', () => {
  it('offers New project and Import from a task board in the empty state, without a duplicate header action', async () => {
    as('ADMIN');
    await renderPage();
    expect(screen.getByText(/Start one from a brief, or import tasks you already track in ClickUp, Linear, Jira or GitHub Issues\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'New project' })).toHaveAttribute('href', '/projects/new');
    expect(screen.getByRole('link', { name: 'Import from a task board' })).toHaveAttribute('href', '/tasks/import');
    expect(screen.queryByRole('link', { name: 'Import tasks' })).not.toBeInTheDocument();
  });

  it('puts Import tasks in the header of a populated board for owners and admins', async () => {
    as('OWNER');
    await renderPage({ ...zero, running: 1 });
    expect(screen.getByRole('link', { name: 'Import tasks' })).toHaveAttribute('href', '/tasks/import');
  });

  it('shows viewers neither', async () => {
    as('VIEWER');
    await renderPage();
    expect(screen.queryByRole('link', { name: /Import/ })).not.toBeInTheDocument();
    as('VIEWER');
    await renderPage({ ...zero, running: 1 });
    expect(screen.queryByRole('link', { name: 'Import tasks' })).not.toBeInTheDocument();
  });
});
