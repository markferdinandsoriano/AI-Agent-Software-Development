import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import OverviewPage from './page';

const apiGet = vi.fn();
const getMe = vi.fn();
const getUsage = vi.fn();
const getUsageSubscriptions = vi.fn();
vi.mock('@/lib/api/client', () => ({ apiGet: (...args: unknown[]) => apiGet(...args) }));
vi.mock('@/lib/session', () => ({ getMe: () => getMe() }));
vi.mock('@/lib/data/live-pages', () => ({
  getUsage: (...args: unknown[]) => getUsage(...args),
  getUsageSubscriptions: () => getUsageSubscriptions(),
  getPendingApprovalCount: () => Promise.resolve(0),
}));
vi.mock('@/lib/data/organization', () => ({ getOrganizationSettings: () => Promise.resolve({ ok: false, error: { status: 500 } }) }));
vi.mock('./overview-stats', () => ({ OverviewStats: () => null }));
vi.mock('./delivery-panel', () => ({ DeliveryPanel: () => null }));
vi.mock('./agent-execution-panel', () => ({
  AgentExecutionPanel: ({ subscriptions }: { subscriptions?: unknown }) => <p>{subscriptions === undefined ? 'no subscriptions' : 'subscriptions shown'}</p>,
}));

const me = (role: string) => ({ ok: true, data: { user: { id: 'u', email: 'a@example.com', name: 'A' }, activeOrganization: { id: 'o', name: 'Acme', role } } });
const overview = { ok: true, data: { counts: {}, recentActivity: [], delivery: null } };
const deferred = <T,>() => {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => (resolve = done));
  return { promise, resolve };
};

beforeEach(() => {
  vi.clearAllMocks();
  getUsage.mockResolvedValue({ ok: true, data: { totals: { runCount: 0 } } });
  getUsageSubscriptions.mockResolvedValue({ ok: true, data: { now: '2026-10-11T12:00:00.000Z', providers: [] } });
});

describe('OverviewPage subscriptions request (Phase 7 ux §6)', () => {
  it('starts the windows request for an Owner alongside the overview, not after it', async () => {
    getMe.mockResolvedValue(me('OWNER'));
    const pending = deferred<typeof overview>();
    apiGet.mockReturnValue(pending.promise);
    const page = OverviewPage();
    // The overview has not answered yet, and the windows request is already in flight.
    await vi.waitFor(() => expect(getUsageSubscriptions).toHaveBeenCalledTimes(1));
    pending.resolve(overview);
    render(await page);
    expect(screen.getByText('subscriptions shown')).toBeInTheDocument();
  });

  it('never asks a Viewer’s windows', async () => {
    getMe.mockResolvedValue(me('VIEWER'));
    apiGet.mockResolvedValue(overview);
    render(await OverviewPage());
    expect(getUsageSubscriptions).not.toHaveBeenCalled();
    expect(screen.getByText('no subscriptions')).toBeInTheDocument();
  });
});
