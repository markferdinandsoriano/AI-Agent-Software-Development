import { describe, expect, it, vi } from 'vitest';
import { proxyEventStream } from './proxy-stream';

const API = 'http://127.0.0.1:4100';

function request(cookie?: string, extra: Record<string, string> = {}) {
  const controller = new AbortController();
  const headers = new Headers({ ...extra, ...(cookie ? { cookie } : {}) });
  return { controller, request: new Request('http://localhost:3100/api/events', { headers, signal: controller.signal }) };
}

function sseResponse() {
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('retry: 3000\n\n'));
    },
  });
  return new Response(body, { status: 200, headers: { 'content-type': 'text/event-stream' } });
}

describe('proxyEventStream', () => {
  it('refuses a request without the session cookie with 401 JSON and never calls the API', async () => {
    const fetchImpl = vi.fn();
    const response = await proxyEventStream({ request: request('other=1').request, apiUrl: API, cookieName: 'aico_session', fetchImpl });
    expect(response.status).toBe(401);
    expect(await response.json()).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('forwards only the session cookie and x-requested-with, with no timeout and the request signal', async () => {
    const fetchImpl = vi.fn(async () => sseResponse());
    const { request: req } = request('aico_session=tok123; tracking=abc', { authorization: 'Bearer x', 'x-forwarded-for': '1.2.3.4' });
    await proxyEventStream({ request: req, apiUrl: API, cookieName: 'aico_session', fetchImpl });
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(`${API}/api/v1/events/stream`);
    expect(init.headers).toEqual({ cookie: 'aico_session=tok123', 'x-requested-with': 'ai-company-web', accept: 'text/event-stream' });
    expect(init.cache).toBe('no-store');
    expect(init.signal).toBe(req.signal);
  });

  it('passes the stream through with no-store, no-transform headers', async () => {
    const fetchImpl = vi.fn(async () => sseResponse());
    const response = await proxyEventStream({ request: request('aico_session=tok').request, apiUrl: API, cookieName: 'aico_session', fetchImpl });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/event-stream; charset=utf-8');
    expect(response.headers.get('cache-control')).toBe('no-cache, no-store, no-transform');
    expect(response.headers.get('x-accel-buffering')).toBe('no');
    expect(await response.body?.getReader().read().then((r) => new TextDecoder().decode(r.value))).toBe('retry: 3000\n\n');
  });

  it('returns an upstream error with the same status and a JSON body', async () => {
    const upstream = { error: { code: 'RATE_LIMITED', message: 'Too many live connections.' } };
    const fetchImpl = vi.fn(async () => new Response(JSON.stringify(upstream), { status: 429, headers: { 'content-type': 'application/json' } }));
    const response = await proxyEventStream({ request: request('aico_session=tok').request, apiUrl: API, cookieName: 'aico_session', fetchImpl });
    expect(response.status).toBe(429);
    expect(await response.json()).toEqual(upstream);

    const forged = vi.fn(async () => Response.json({ error: { code: 'UNAUTHENTICATED', message: 'x', extra: '<script>' }, other: 1 }, { status: 401 }));
    const third = await proxyEventStream({ request: request('aico_session=tok').request, apiUrl: API, cookieName: 'aico_session', fetchImpl: forged });
    expect(await third.json()).toEqual({ error: { code: 'UNAUTHENTICATED', message: 'x' } });
    const unknownCode = vi.fn(async () => Response.json({ error: { code: 'NOPE', message: 'x' } }, { status: 500 }));
    const fourth = await proxyEventStream({ request: request('aico_session=tok').request, apiUrl: API, cookieName: 'aico_session', fetchImpl: unknownCode });
    expect(fourth.status).toBe(500);
    expect((await fourth.json()).error.code).toBe('INTERNAL');

    const unauthenticated = vi.fn(async () => new Response('not json', { status: 401 }));
    const second = await proxyEventStream({ request: request('aico_session=tok').request, apiUrl: API, cookieName: 'aico_session', fetchImpl: unauthenticated });
    expect(second.status).toBe(401);
    expect((await second.json()).error.code).toBe('INTERNAL');
  });

  it('answers 503 JSON when the API cannot be reached', async () => {
    const fetchImpl = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const response = await proxyEventStream({ request: request('aico_session=tok').request, apiUrl: API, cookieName: 'aico_session', fetchImpl });
    expect(response.status).toBe(503);
    expect((await response.json()).error.code).toBe('SERVICE_UNAVAILABLE');
  });

  it('cancels the upstream body when the client disconnects', async () => {
    let cancelled = false;
    const body = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled = true;
      },
    });
    const fetchImpl = vi.fn(async () => new Response(body, { status: 200 }));
    const { request: req, controller } = request('aico_session=tok');
    const response = await proxyEventStream({ request: req, apiUrl: API, cookieName: 'aico_session', fetchImpl });
    const reader = response.body!.getReader();
    controller.abort();
    await reader.cancel();
    expect(cancelled).toBe(true);
  });

  it('forwards the client IP only behind a trusted proxy, overwriting the header', async () => {
    const fetchImpl = vi.fn(async () => sseResponse());
    const headers = { 'x-forwarded-for': 'spoofed, 203.0.113.7' };
    await proxyEventStream({ request: request('aico_session=tok', headers).request, apiUrl: API, cookieName: 'aico_session', fetchImpl, trustProxy: true });
    const [, trusted] = fetchImpl.mock.calls[0] as unknown as [URL, RequestInit];
    expect((trusted.headers as Record<string, string>)['x-forwarded-for']).toBe('203.0.113.7');
    await proxyEventStream({ request: request('aico_session=tok', headers).request, apiUrl: API, cookieName: 'aico_session', fetchImpl, trustProxy: false });
    const [, untrusted] = fetchImpl.mock.calls[1] as unknown as [URL, RequestInit];
    expect(untrusted.headers as Record<string, string>).not.toHaveProperty('x-forwarded-for');
  });
});
