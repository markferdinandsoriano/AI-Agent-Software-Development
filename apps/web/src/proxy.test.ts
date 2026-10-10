import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { proxy } from './proxy';

const call = (path: string, cookie?: string) =>
  proxy(new NextRequest(`http://localhost:3000${path}`, cookie ? { headers: { cookie } } : undefined));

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
});
