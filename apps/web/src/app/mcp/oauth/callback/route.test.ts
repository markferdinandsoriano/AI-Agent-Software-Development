import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiSend } from '@/lib/api/client';
import { GET } from './route';

vi.mock('@/lib/api/client', () => ({ apiSend: vi.fn() }));

const id = '0190a000-0000-7000-8000-0000000000aa';
const call = (query: string) => GET(new NextRequest(`http://localhost:4000/mcp/oauth/callback${query}`));
const location = (response: Response) => response.headers.get('location') ?? '';

beforeEach(() => vi.mocked(apiSend).mockReset());

describe('GET /mcp/oauth/callback', () => {
  it('forwards state and code to the API and lands on the server page, finishing sign-in', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { connectionId: id }, sessionToken: null });
    const response = await call('?state=st-123&code=co-456');
    expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/mcp-connections/oauth/callback', { state: 'st-123', code: 'co-456' }, expect.anything());
    expect(response.status).toBe(303);
    expect(new URL(location(response)).pathname).toBe(`/mcp/${id}`);
    expect(new URL(location(response)).search).toBe('?signin=finishing');
    expect(location(response)).not.toContain('st-123');
    expect(location(response)).not.toContain('co-456');
  });

  it('forwards a provider error so the API can record the denial, then shows the server', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { connectionId: id }, sessionToken: null });
    const response = await call('?state=st-123&error=access_denied');
    expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/mcp-connections/oauth/callback', { state: 'st-123', error: 'access_denied' }, expect.anything());
    expect(new URL(location(response)).pathname).toBe(`/mcp/${id}`);
    expect(new URL(location(response)).search).toBe('');
  });

  it.each([
    ['an API refusal', { ok: false, error: { status: 400, code: 'BAD_REQUEST', message: 'Invalid' } }],
    ['an unreachable API', { ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: 'down' } }],
  ])('redirects to the failed banner on %s, without the state or code', async (_name, result) => {
    vi.mocked(apiSend).mockResolvedValue(result as never);
    const response = await call('?state=st-123&code=co-456');
    expect(response.status).toBe(303);
    expect(location(response)).toBe('http://localhost:4000/mcp?oauth=failed');
  });

  it.each(['', '?code=co-456', '?state=st-123', '?state=has%20space&code=c'])('refuses a malformed callback %s without calling the API', async (query) => {
    const response = await call(query);
    expect(apiSend).not.toHaveBeenCalled();
    expect(location(response)).toBe('http://localhost:4000/mcp?oauth=failed');
  });
});
