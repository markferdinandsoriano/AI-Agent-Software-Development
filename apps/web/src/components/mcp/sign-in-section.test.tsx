import { act, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { mcpDetail } from '../../../test/mcp-fixtures';
import { SignInSection } from './sign-in-section';
import { showsSignIn, signInPhase } from './sign-in-state';

vi.mock('@/lib/actions/integrations', () => ({ reauthorizeMcpConnectionAction: vi.fn(async () => ({ status: 'idle' })) }));

const me = '0190a000-0000-7000-8000-00000000000a';
const other = { id: '0190a000-0000-7000-8000-00000000000b', name: 'Ada Admin' };
const soon = () => new Date(Date.now() + 5 * 60_000).toISOString();
const pending = (over = {}) =>
  mcpDetail({ authType: 'oauth', status: 'pending_auth', host: 'mcp.clickup.com', secretLast4: null, oauthStartedBy: { id: me, name: 'Me' }, ...over });

afterEach(() => vi.useRealTimers());

describe('showsSignIn', () => {
  it('applies to pending sign-in and OAuth sign-in failures only', () => {
    expect(showsSignIn(pending())).toBe(true);
    expect(showsSignIn(mcpDetail({ authType: 'oauth', status: 'error', statusCode: 'oauth_denied' }))).toBe(true);
    expect(showsSignIn(mcpDetail({ authType: 'oauth', status: 'error', statusCode: 'unreachable' }))).toBe(false);
    expect(showsSignIn(mcpDetail({ authType: 'bearer', status: 'error', statusCode: 'auth_rejected' }))).toBe(false);
    expect(showsSignIn(mcpDetail({ authType: 'oauth', status: 'connected' }))).toBe(false);
  });

  it('tells the live region which row the viewer sees', () => {
    expect(signInPhase(pending(), me, false)).toBe('preparing');
    expect(signInPhase(pending({ authorizeUrl: 'https://a.example/x', oauthStateExpiresAt: soon() }), me, false)).toBe('ready');
    expect(signInPhase(pending(), me, true)).toBe('finishing');
    expect(signInPhase(pending({ oauthStartedBy: other }), me, false)).toBe('other');
  });
});

describe('SignInSection', () => {
  it('offers the initiator a same-tab Continue link showing only the host, with the expiry time', () => {
    const expires = '2026-12-01T10:42:00.000Z';
    vi.useFakeTimers({ now: new Date('2026-12-01T10:35:00.000Z'), shouldAdvanceTime: true });
    const url = 'https://auth.clickup.com/oauth/authorize?state=SECRETSTATE&client_id=x';
    render(<SignInSection connection={pending({ authorizeUrl: url, oauthStateExpiresAt: expires })} manage viewerId={me} signin={null} />);
    expect(screen.getByRole('heading', { name: 'Sign in to mcp.clickup.com' })).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Continue to sign in at auth.clickup.com' });
    expect(link).toHaveAttribute('href', url);
    expect(link).not.toHaveAttribute('target');
    expect(screen.queryByText(/SECRETSTATE/)).not.toBeInTheDocument();
    expect(screen.getByText('This link works until 10:42 UTC.')).toBeInTheDocument();
  });

  it('offers a loopback http link (e2e, C-23) but never another scheme', () => {
    const { unmount } = render(
      <SignInSection connection={pending({ authorizeUrl: 'http://127.0.0.1:4319/authorize?state=s', oauthStateExpiresAt: soon() })} manage viewerId={me} signin={null} />,
    );
    expect(screen.getByRole('link', { name: 'Continue to sign in at 127.0.0.1:4319' })).toBeInTheDocument();
    unmount();
    render(<SignInSection connection={pending({ authorizeUrl: 'http://evil.example/authorize', oauthStateExpiresAt: soon() })} manage viewerId={me} signin={null} />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('The sign-in address this server gave isn’t https, so it isn’t offered. Check the server URL.')).toBeInTheDocument();
  });

  it('says what it waits for: preparing, then finishing after the callback', () => {
    const { rerender } = render(<SignInSection connection={pending()} manage viewerId={me} signin={null} />);
    expect(screen.getByText(/Preparing sign-in… This platform is asking/)).toBeInTheDocument();
    rerender(<SignInSection connection={pending()} manage viewerId={me} signin="finishing" />);
    expect(screen.getByText('Finishing sign-in: exchanging the approval for access…')).toBeInTheDocument();
  });

  it('expires the link on the client clock, announces it, and offers Sign in again', async () => {
    vi.useFakeTimers({ now: new Date('2026-12-01T10:35:00.000Z') });
    render(
      <SignInSection
        connection={pending({ authorizeUrl: 'https://auth.clickup.com/a', oauthStateExpiresAt: '2026-12-01T10:36:00.000Z' })}
        manage
        viewerId={me}
        signin={null}
      />,
    );
    expect(screen.getByRole('link', { name: /Continue to sign in/ })).toBeInTheDocument();
    await act(async () => {
      vi.advanceTimersByTime(61_000);
    });
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('The sign-in link expired after 10 minutes, so it can’t be used.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
  });

  it('tells another admin who must finish, and lets them start again, replacing it', () => {
    render(<SignInSection connection={pending({ oauthStartedBy: other })} manage viewerId={me} signin={null} />);
    expect(screen.getByText(/Waiting for Ada Admin to sign in\. Only the person who started sign-in can finish it\./)).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Start sign-in again (replaces Ada Admin’s pending sign-in)' })).toHaveTextContent('Start sign-in again');
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
  });

  it('gives viewers the waiting sentence with no actions', () => {
    render(<SignInSection connection={pending({ oauthStartedBy: other })} manage={false} viewerId={me} signin={null} />);
    expect(screen.getByText('Waiting for Ada Admin to sign in. Owners and admins finish sign-in.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('explains a denied sign-in with Sign in again, or who can fix it for viewers', () => {
    const denied = mcpDetail({ authType: 'oauth', status: 'error', statusCode: 'oauth_denied' });
    const { unmount } = render(<SignInSection connection={denied} manage viewerId={me} signin={null} />);
    expect(screen.getByText('Access was denied on the sign-in page, so nothing was connected. Sign in again to retry.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Sign in again' })).toBeInTheDocument();
    unmount();
    render(<SignInSection connection={denied} manage={false} viewerId={me} signin={null} />);
    expect(screen.getByText(/An owner or admin can sign in again\./)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('focuses the Sign-in heading on arrival from Add server', async () => {
    render(<SignInSection connection={pending()} manage viewerId={me} signin="started" />);
    await vi.waitFor(() => expect(screen.getByRole('heading', { name: 'Sign in to mcp.clickup.com' })).toHaveFocus());
  });
});
