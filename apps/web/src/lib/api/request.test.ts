import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { API_TIMEOUT_MESSAGE, API_UNREACHABLE_MESSAGE, performApiRequest } from './request';

const base = { baseUrl: 'http://api.test', sessionCookieName: 'aico_session' } as const;
const schema = z.object({ ok: z.literal(true) });

function respond(status: number, body: unknown, headers: Record<string, string> = {}) {
  return vi.fn<typeof fetch>().mockResolvedValue(
    new Response(body === null ? null : JSON.stringify(body), {
      status,
      headers: { 'content-type': 'application/json', ...headers },
    }),
  );
}

describe('performApiRequest', () => {
  it('parses successful responses and extracts the session token', async () => {
    const fetchImpl = respond(200, { ok: true }, { 'set-cookie': 'aico_session=tok123; Path=/; HttpOnly' });
    const result = await performApiRequest({ ...base, path: '/x', method: 'GET', parse: (j) => schema.parse(j), fetchImpl });
    expect(result).toEqual({ ok: true, data: { ok: true }, sessionToken: 'tok123' });
  });

  it('sends the client header, cookie, forwarded IP and JSON body', async () => {
    const fetchImpl = respond(200, { ok: true });
    await performApiRequest({
      ...base,
      path: '/api/v1/things',
      method: 'POST',
      body: { a: 1 },
      cookie: 'aico_session=abc',
      forwardedFor: '203.0.113.9',
      parse: (j) => schema.parse(j),
      fetchImpl,
    });
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe('http://api.test/api/v1/things');
    expect(init?.headers).toMatchObject({
      'x-requested-with': 'ai-company-web',
      cookie: 'aico_session=abc',
      'x-forwarded-for': '203.0.113.9',
      'content-type': 'application/json',
    });
    expect(init?.body).toBe('{"a":1}');
  });

  it('sends no x-forwarded-for when no client IP is supplied', async () => {
    const fetchImpl = respond(200, { ok: true });
    await performApiRequest({ ...base, path: '/x', method: 'GET', parse: (j) => schema.parse(j), fetchImpl });
    expect(fetchImpl.mock.calls[0]![1]?.headers).not.toHaveProperty('x-forwarded-for');
  });

  it('returns null data for 204 responses', async () => {
    const result = await performApiRequest({ ...base, path: '/x', method: 'DELETE', parse: () => null, fetchImpl: respond(204, null) });
    expect(result).toEqual({ ok: true, data: null, sessionToken: null });
  });

  it('surfaces API error bodies', async () => {
    const fetchImpl = respond(409, { error: { code: 'CONFLICT', message: 'Taken.' } });
    const result = await performApiRequest({ ...base, path: '/x', method: 'POST', parse: () => null, fetchImpl });
    expect(result).toEqual({ ok: false, error: { status: 409, code: 'CONFLICT', message: 'Taken.' } });
  });

  it('reports an unreachable API instead of throwing', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    const result = await performApiRequest({ ...base, path: '/x', method: 'GET', parse: () => null, fetchImpl });
    expect(result).toEqual({ ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: API_UNREACHABLE_MESSAGE } });
  });

  it('treats malformed error bodies and unexpected success bodies as INTERNAL', async () => {
    const badError = await performApiRequest({
      ...base,
      path: '/x',
      method: 'GET',
      parse: () => null,
      fetchImpl: vi.fn<typeof fetch>().mockResolvedValue(new Response('<html>', { status: 502 })),
    });
    expect(badError).toMatchObject({ ok: false, error: { status: 502, code: 'INTERNAL' } });
    const badBody = await performApiRequest({ ...base, path: '/x', method: 'GET', parse: (j) => schema.parse(j), fetchImpl: respond(200, { nope: 1 }) });
    expect(badBody).toMatchObject({ ok: false, error: { code: 'INTERNAL' } });
  });

  it('tells a timeout apart from an unreachable API (C-26, REQ-53)', async () => {
    const timeout = vi.fn<typeof fetch>().mockRejectedValue(new DOMException('The operation timed out.', 'TimeoutError'));
    expect(await performApiRequest({ ...base, path: '/x', method: 'PUT', body: {}, parse: () => null, fetchImpl: timeout, timeoutMs: 30_000 })).toEqual({
      ok: false,
      error: { status: 0, code: 'API_TIMEOUT', message: API_TIMEOUT_MESSAGE },
    });
    const refused = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    expect(await performApiRequest({ ...base, path: '/x', method: 'GET', parse: () => null, fetchImpl: refused })).toEqual({
      ok: false,
      error: { status: 0, code: 'API_UNREACHABLE', message: API_UNREACHABLE_MESSAGE },
    });
  });

  it('passes the caller’s timeout to the abort signal', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    await performApiRequest({ ...base, path: '/x', method: 'GET', parse: () => null, fetchImpl: respond(200, { ok: true }), timeoutMs: 30_000 });
    expect(spy).toHaveBeenCalledWith(30_000);
    spy.mockRestore();
  });
});
