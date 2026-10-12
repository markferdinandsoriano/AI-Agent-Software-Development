import { describe, expect, it, vi } from 'vitest';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '@aico/shared';
import { proxyArtifactMarkdown } from './markdown-proxy';

const id = '0190a000-0000-7000-8000-0000000000aa';
const markdown = '# Requirements\n\nText \\<b\\>\n';

function request(cookie: string | null = 'aico_session=tok_123', headers: Record<string, string> = {}) {
  return new Request(`http://localhost:3100/api/artifacts/${id}/markdown`, {
    headers: { ...(cookie ? { cookie: `other=1; ${cookie}` } : {}), 'x-forwarded-for': '203.0.113.9', 'user-agent': 'x', ...headers },
  });
}

function upstream(status: number, body: BodyInit | null, headers: Record<string, string> = {}) {
  return vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status, headers }));
}

const ok = () =>
  upstream(200, markdown, {
    'content-type': 'text/markdown; charset=utf-8',
    'content-disposition': 'attachment; filename="requirements-v1.md"',
    'x-content-type-options': 'nosniff',
    'set-cookie': 'leak=1',
  });

const run = (fetchImpl: typeof fetch, req = request(), artifactId = id) =>
  proxyArtifactMarkdown({ request: req, id: artifactId, apiUrl: 'http://127.0.0.1:4100', cookieName: 'aico_session', fetchImpl });

describe('proxyArtifactMarkdown', () => {
  it('streams the file with its type, attachment name and nosniff, forwarding only the session and client header', async () => {
    const fetchImpl = ok();
    const response = await run(fetchImpl);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/markdown; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="requirements-v1.md"');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.text()).toBe(markdown);

    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe(`http://127.0.0.1:4100/api/v1/artifacts/${id}/markdown`);
    expect(init?.headers).toEqual({ cookie: 'aico_session=tok_123', [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE, accept: 'text/markdown' });
  });

  it('refuses a file declared larger than 512 KiB', async () => {
    const big = upstream(200, markdown, {
      'content-type': 'text/markdown; charset=utf-8',
      'content-disposition': 'attachment; filename="requirements-v1.md"',
      'content-length': String(512 * 1024 + 1),
    });
    const response = await run(big);
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/artifacts/${id}?notice=download-failed`);
  });

  it('stops a stream that grows past 512 KiB without a declared length', async () => {
    const chunk = new Uint8Array(200 * 1024).fill(97);
    let sent = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (sent >= 4) controller.close();
        else {
          sent += 1;
          controller.enqueue(chunk);
        }
      },
    });
    const response = await run(
      upstream(200, body, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="requirements-v1.md"' }),
    );
    expect(response.status).toBe(200);
    await expect(response.text()).rejects.toThrow();
    const small = await run(ok());
    expect(await small.text()).toBe(markdown);
  });

  it('forwards the client IP only behind a trusted proxy', async () => {
    const fetchImpl = ok();
    await proxyArtifactMarkdown({ request: request(), id, apiUrl: 'http://127.0.0.1:4100', cookieName: 'aico_session', fetchImpl, trustProxy: true });
    expect((fetchImpl.mock.calls[0]![1]?.headers as Record<string, string>)['x-forwarded-for']).toBe('203.0.113.9');
  });

  it('refuses a malformed id without calling the API', async () => {
    const fetchImpl = ok();
    const response = await run(fetchImpl, request(), '..%2F..%2Fauth');
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe('/artifacts');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('sends a visitor without a session, or with an expired one, to sign in', async () => {
    const none = await run(ok(), request(null));
    expect(none.status).toBe(303);
    expect(none.headers.get('location')).toBe(`/login?next=${encodeURIComponent(`/artifacts/${id}`)}`);
    const expired = await run(upstream(401, JSON.stringify({ error: { code: 'UNAUTHENTICATED', message: 'Sign in.' } })));
    expect(expired.headers.get('location')).toBe(`/login?next=${encodeURIComponent(`/artifacts/${id}`)}`);
  });

  it('sends a missing artifact back to its page, which renders not found', async () => {
    const response = await run(upstream(404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found.' } })));
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/artifacts/${id}`);
  });

  it.each([
    ['an unavailable artifact', () => upstream(500, JSON.stringify({ error: { code: 'ARTIFACT_UNAVAILABLE', message: 'x' } }))],
    ['an unreachable API', () => vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'))],
    ['an unexpected file name', () => upstream(200, markdown, { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="../x.html"' })],
    ['an unexpected type', () => upstream(200, '<b>x</b>', { 'content-type': 'text/html', 'content-disposition': 'attachment; filename="backlog-v1.md"' })],
  ])('answers %s with a redirect to the artifact page and the download-failed notice', async (_label, make) => {
    const response = await run(make());
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/artifacts/${id}?notice=download-failed`);
  });
});
