import { describe, expect, it, vi } from 'vitest';
import { CLIENT_HEADER_NAME, CLIENT_HEADER_VALUE } from '@aico/shared';
import { checkLogHref, MAX_LOG_BYTES, proxyCheckLog, releaseCheckLogHref } from './log-proxy';

const id = '0190a000-0000-7000-8000-0000000000aa';
const pr = '0190a000-0000-7000-8000-0000000000bb';
const log = '\u001b[31m<script>alert(1)</script>\u001b[0m\nnpm ci\n';
const page = `/pull-requests/${pr}`;

function request(cookie: string | null = 'aico_session=tok_123') {
  return new Request(`http://localhost:3100${checkLogHref(id, pr)}`, {
    headers: { ...(cookie ? { cookie: `other=1; ${cookie}` } : {}), 'x-forwarded-for': '203.0.113.9' },
  });
}

function upstream(status: number, body: BodyInit | null, headers: Record<string, string> = {}) {
  return vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status, headers }));
}

const okHeaders = {
  'content-type': 'text/plain; charset=utf-8',
  'content-disposition': `attachment; filename="pr-3-install-0190a000.log"`,
  'x-content-type-options': 'nosniff',
};
const ok = () => upstream(200, log, { ...okHeaders, 'set-cookie': 'leak=1' });

const run = (fetchImpl: typeof fetch, input: { req?: Request; checkRunId?: string; pullRequestId?: string | null; releaseId?: string | null } = {}) =>
  proxyCheckLog({
    request: input.req ?? request(),
    id: input.checkRunId ?? id,
    pullRequestId: input.pullRequestId === undefined ? pr : input.pullRequestId,
    releaseId: input.releaseId ?? null,
    apiUrl: 'http://127.0.0.1:4100',
    cookieName: 'aico_session',
    fetchImpl,
  });

describe('checkLogHref', () => {
  it('builds the same-origin route with the pull request it returns to', () => {
    expect(checkLogHref(id, pr)).toBe(`/api/check-runs/${id}/log?pr=${pr}`);
  });
});

describe('proxyCheckLog', () => {
  it('streams the log as a plain-text attachment with nosniff, forwarding only the session and client header', async () => {
    const fetchImpl = ok();
    const response = await run(fetchImpl);
    expect(response.status).toBe(200);
    expect(response.headers.get('content-type')).toBe('text/plain; charset=utf-8');
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="pr-3-install-0190a000.log"');
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(response.headers.get('set-cookie')).toBeNull();
    expect(await response.text()).toBe(log);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(String(url)).toBe(`http://127.0.0.1:4100/api/v1/check-runs/${id}/log`);
    expect(init?.headers).toEqual({ cookie: 'aico_session=tok_123', [CLIENT_HEADER_NAME]: CLIENT_HEADER_VALUE, accept: 'text/plain' });
  });

  it('sends a signed-out user to sign in, back to the pull request', async () => {
    const fetchImpl = ok();
    const response = await run(fetchImpl, { req: request(null) });
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(`/login?next=${encodeURIComponent(page)}`);
    expect(fetchImpl).not.toHaveBeenCalled();
    const expired = await run(upstream(401, null));
    expect(expired.headers.get('location')).toBe(`/login?next=${encodeURIComponent(page)}`);
  });

  it('returns to the pull request without a notice for a missing or other organization’s log (404)', async () => {
    const response = await run(upstream(404, JSON.stringify({ error: { code: 'NOT_FOUND', message: 'Not found.' } }), { 'content-type': 'application/json' }));
    expect(response.status).toBe(303);
    expect(response.headers.get('location')).toBe(page);
  });

  it('maps a log that failed its integrity check to log-unavailable, and other failures to log-download-failed', async () => {
    const unavailable = await run(
      upstream(500, JSON.stringify({ error: { code: 'ARTIFACT_UNAVAILABLE', message: 'This log cannot be shown.' } }), {
        'content-type': 'application/json; charset=utf-8',
      }),
    );
    expect(unavailable.headers.get('location')).toBe(`${page}?notice=log-unavailable`);
    const internal = await run(upstream(500, JSON.stringify({ error: { code: 'INTERNAL', message: 'Boom.' } }), { 'content-type': 'application/json' }));
    expect(internal.headers.get('location')).toBe(`${page}?notice=log-download-failed`);
    const html = await run(upstream(500, '<html>ARTIFACT_UNAVAILABLE</html>', { 'content-type': 'text/html' }));
    expect(html.headers.get('location')).toBe(`${page}?notice=log-download-failed`);
    const unreachable = await run(vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed')));
    expect(unreachable.headers.get('location')).toBe(`${page}?notice=log-download-failed`);
  });

  it('refuses a response whose type, attachment name or size isn’t the documented one', async () => {
    for (const headers of [
      { ...okHeaders, 'content-type': 'text/html' },
      { ...okHeaders, 'content-disposition': 'inline' },
      { ...okHeaders, 'content-disposition': 'attachment; filename="../../evil.sh"' },
      { ...okHeaders, 'content-length': String(MAX_LOG_BYTES + 1) },
    ]) {
      const response = await run(upstream(200, log, headers));
      expect(response.headers.get('location')).toBe(`${page}?notice=log-download-failed`);
    }
  });

  it('never builds a location from anything but validated ids', async () => {
    const fetchImpl = ok();
    const badRun = await run(fetchImpl, { checkRunId: '../../admin' });
    expect(badRun.headers.get('location')).toBe(page);
    const badPr = await run(upstream(404, null), { pullRequestId: 'https://evil.example' });
    expect(badPr.headers.get('location')).toBe('/repositories');
    const noPr = await run(upstream(500, null), { pullRequestId: null });
    expect(noPr.headers.get('location')).toBe('/repositories?notice=log-download-failed');
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('relays a release check log and returns to the release page when it fails (REQ-109: no pull request needed)', async () => {
    const release = '0190a000-0000-7000-8000-0000000000cc';
    const releaseHeaders = { ...okHeaders, 'content-disposition': 'attachment; filename="release-0.1.0-rc2-smoke-0190a000.log"' };
    const response = await run(upstream(200, log, releaseHeaders), { pullRequestId: null, releaseId: release });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe('attachment; filename="release-0.1.0-rc2-smoke-0190a000.log"');
    const pkg = await run(upstream(200, log, { ...okHeaders, 'content-disposition': 'attachment; filename="release-12.34.56-rc12-package-0190a000.log"' }), {
      pullRequestId: null,
      releaseId: release,
    });
    expect(pkg.status).toBe(200);
    const failed = await run(upstream(500, null), { pullRequestId: null, releaseId: release });
    expect(failed.headers.get('location')).toBe(`/releases/${release}?notice=log-download-failed`);
    const missing = await run(upstream(404, null), { pullRequestId: null, releaseId: release });
    expect(missing.headers.get('location')).toBe(`/releases/${release}`);
    const bad = await run(upstream(200, log, { ...okHeaders, 'content-disposition': 'attachment; filename="release-0.1-rc2-smoke-0190a000.log"' }), {
      pullRequestId: null,
      releaseId: release,
    });
    expect(bad.headers.get('location')).toBe(`/releases/${release}?notice=log-download-failed`);
    expect(releaseCheckLogHref(id, release)).toBe(`/api/check-runs/${id}/log?release=${release}`);
  });
});
