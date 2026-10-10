import { render, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InvitationLookup } from '@aico/shared';
import InvitePage from './page';

const apiGet = vi.fn();
const getMe = vi.fn();
vi.mock('@/lib/api/client', () => ({ apiGet: (...args: unknown[]) => apiGet(...args) }));
vi.mock('@/lib/session', () => ({ getMe: () => getMe() }));
vi.mock('@/lib/actions/auth', () => ({ logoutAction: vi.fn() }));
vi.mock('@/lib/actions/invitations', () => ({ acceptInvitationAction: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';
const invitation = (overrides: Partial<InvitationLookup> = {}): InvitationLookup => ({
  organizationName: 'Acme',
  email: 'new@example.com',
  role: 'VIEWER',
  status: 'PENDING',
  accountExists: false,
  ...overrides,
});
const signedOut = { ok: false, error: { status: 401, code: 'UNAUTHENTICATED', message: 'no' } };
const signedIn = (email: string) => ({ ok: true, data: { user: { id: 'u', email, name: 'N' }, activeOrganization: null } });

async function renderPage(token = TOKEN) {
  render(await InvitePage({ params: Promise.resolve({ token }) }));
}

beforeEach(() => {
  apiGet.mockReset();
  getMe.mockReset();
  getMe.mockResolvedValue(signedOut);
});

describe('InvitePage', () => {
  it('rejects a malformed token without calling the API', async () => {
    await renderPage('../../etc/passwd');
    expect(screen.getByRole('heading', { level: 1, name: /isn’t valid/ })).toBeInTheDocument();
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('shows the invalid state for an unknown token', async () => {
    apiGet.mockResolvedValue({ ok: false, error: { status: 404, code: 'NOT_FOUND', message: 'x' } });
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: /isn’t valid/ })).toBeInTheDocument();
  });

  it.each([
    ['REVOKED', 'was revoked'],
    ['EXPIRED', 'has expired'],
    ['ACCEPTED', 'has already been used'],
  ] as const)('shows a text-only state for a %s invitation', async (status, text) => {
    apiGet.mockResolvedValue({ ok: true, data: invitation({ status }) });
    await renderPage();
    expect(screen.getByRole('heading', { level: 1, name: /can’t be used/ })).toBeInTheDocument();
    expect(screen.getByText(new RegExp(text))).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('warns when the invited role is Owner, and only then', async () => {
    apiGet.mockResolvedValue({ ok: true, data: invitation({ role: 'OWNER' }) });
    await renderPage();
    expect(screen.getByText('This invitation grants the Owner role')).toBeInTheDocument();
  });

  it('shows no Owner warning for other roles', async () => {
    apiGet.mockResolvedValue({ ok: true, data: invitation({ role: 'ADMIN' }) });
    await renderPage();
    expect(screen.queryByText(/grants the Owner role/)).not.toBeInTheDocument();
  });

  it('offers registration when signed out and no account exists', async () => {
    apiGet.mockResolvedValue({ ok: true, data: invitation() });
    await renderPage();
    expect(screen.getByRole('button', { name: 'Create account and join' })).toBeInTheDocument();
  });

  it('offers sign-in that returns to the invitation when an account exists', async () => {
    apiGet.mockResolvedValue({ ok: true, data: invitation({ accountExists: true }) });
    await renderPage();
    expect(screen.getByRole('link', { name: 'Sign in to accept' })).toHaveAttribute('href', `/login?next=${encodeURIComponent(`/invite/${TOKEN}`)}`);
  });

  it('asks a user signed in with another account to switch', async () => {
    apiGet.mockResolvedValue({ ok: true, data: invitation() });
    getMe.mockResolvedValue(signedIn('other@example.com'));
    await renderPage();
    expect(screen.getByText(/signed in as other@example.com/)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign out and switch account' })).toBeInTheDocument();
  });

  it('lets the matching signed-in user accept directly', async () => {
    apiGet.mockResolvedValue({ ok: true, data: invitation() });
    getMe.mockResolvedValue(signedIn('new@example.com'));
    await renderPage();
    expect(screen.getByRole('button', { name: 'Accept invitation' })).toBeInTheDocument();
    expect(screen.queryByLabelText('Password')).not.toBeInTheDocument();
  });
});
