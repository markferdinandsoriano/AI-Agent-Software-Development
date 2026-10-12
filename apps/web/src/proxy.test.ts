import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from './proxy';

const call = (path: string, cookie?: string) =>
  proxy(new NextRequest(`http://localhost:4000${path}`, cookie ? { headers: { cookie } } : undefined));

describe('proxy', () => {
  it.each(['/login', '/signup', '/invite', '/invite/abc123', '/login/x'])('lets %s through without a session', (path) => {
    expect(call(path).headers.get('location')).toBeNull();
  });

  it('does not treat look-alike prefixes as public', () => {
    const response = call('/invitee');
    expect(response.status).toBe(307);
    expect(new URL(response.headers.get('location')!).pathname).toBe('/login');
  });

  it('lets requests with a session cookie through', () => {
    expect(call('/organization', 'aico_session=tok').headers.get('location')).toBeNull();
  });

  it('adds ?next= only for non-root paths', () => {
    expect(new URL(call('/').headers.get('location')!).search).toBe('');
    const url = new URL(call('/organization?tab=agents').headers.get('location')!);
    expect(url.pathname).toBe('/login');
    expect(url.searchParams.get('next')).toBe('/organization?tab=agents');
  });

  it('answers /api/* without a session with 401 JSON instead of a redirect', async () => {
    const response = call('/api/events');
    expect(response.status).toBe(401);
    expect(response.headers.get('location')).toBeNull();
    expect(await response.json()).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } });
    expect(call('/api/events', 'aico_session=tok').headers.get('location')).toBeNull();
    expect(call('/api/events', 'aico_session=tok').status).toBe(200);
  });

  it('sends a Markdown download without a session to sign in, back to the artifact afterwards', () => {
    const id = '0190a000-0000-7000-8000-0000000000aa';
    const response = call(`/api/artifacts/${id}/markdown`);
    expect(response.status).toBe(307);
    const url = new URL(response.headers.get('location')!);
    expect(url.pathname).toBe('/login');
    expect(url.searchParams.get('next')).toBe(`/artifacts/${id}`);
    expect(call('/api/artifacts/not-a-uuid/markdown').status).toBe(401);
  });

  it('still redirects look-alike /api prefixes as pages', () => {
    expect(call('/apis').status).toBe(307);
  });

  it('sends a release report download without a session to sign in, back to the release', () => {
    const id = '0190a000-0000-7000-8000-0000000000aa';
    const url = new URL(call(`/api/releases/${id}/report`).headers.get('location')!);
    expect(url.pathname).toBe('/login');
    expect(url.searchParams.get('next')).toBe(`/releases/${id}`);
  });

  it('sends an OAuth callback without a session to the failed banner, never to sign in with the code or state (C-5)', () => {
    const response = call('/mcp/oauth/callback?state=secret-state&code=secret-code');
    expect([303, 307]).toContain(response.status);
    const location = response.headers.get('location')!;
    const url = new URL(location);
    expect(url.pathname).toBe('/mcp');
    expect(url.search).toBe('?oauth=failed');
    expect(location).not.toContain('secret');
    expect(call('/mcp/oauth/callback?state=s&code=c', 'aico_session=tok').headers.get('location')).toBeNull();
  });
});
