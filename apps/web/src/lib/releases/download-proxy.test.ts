import { describe, expect, it, vi } from 'vitest';
import { deploymentLogHref, MAX_REPORT_BYTES, proxyDeploymentLog, proxyReleaseReport, releaseReportHref } from './download-proxy';

const id = '0190a000-0000-7000-8000-0000000000aa';
const env = '0190a000-0000-7000-8000-0000000000bb';
const request = (url: string, cookie: string | null = 'aico_session=tok') => new Request(`http://localhost:3100${url}`, { headers: cookie ? { cookie } : {} });
const upstream = (status: number, body: BodyInit | null, headers: Record<string, string> = {}) =>
  vi.fn<typeof fetch>().mockResolvedValue(new Response(body, { status, headers }));
const base = { apiUrl: 'http://127.0.0.1:4100', cookieName: 'aico_session' };

describe('proxyReleaseReport (Phase 6 ux §5.7)', () => {
  const md = { 'content-type': 'text/markdown; charset=utf-8', 'content-disposition': 'attachment; filename="beacon-v0.1.0-rc2-report-1.md"' };
  const json = { 'content-type': 'application/json; charset=utf-8', 'content-disposition': 'attachment; filename="beacon-v0.1.0-rc2-report-1.json"' };

  it('relays a Markdown or JSON report with its exact type and server-built name', async () => {
    const fetchImpl = upstream(200, '# Report', md);
    const response = await proxyReleaseReport({ ...base, request: request(releaseReportHref(id, 'md', 1)), id, format: 'md', version: '1', fetchImpl });
    expect(response.status).toBe(200);
    expect(response.headers.get('content-disposition')).toBe(md['content-disposition']);
    expect(response.headers.get('x-content-type-options')).toBe('nosniff');
    expect(String(fetchImpl.mock.calls[0]![0])).toBe(`http://127.0.0.1:4100/api/v1/releases/${id}/report?format=md&version=1`);
    const asJson = await proxyReleaseReport({ ...base, request: request('/x'), id, format: 'json', version: null, fetchImpl: upstream(200, '{}', json) });
    expect(asJson.headers.get('content-type')).toBe('application/json; charset=utf-8');
  });

  it('maps failures to the release page with the report notices', async () => {
    const page = `/releases/${id}`;
    const unavailable = await proxyReleaseReport({
      ...base,
      request: request('/x'),
      id,
      format: 'md',
      version: '1',
      fetchImpl: upstream(500, JSON.stringify({ error: { code: 'ARTIFACT_UNAVAILABLE', message: 'x' } }), { 'content-type': 'application/json' }),
    });
    expect(unavailable.headers.get('location')).toBe(`${page}?notice=report-unavailable`);
    const failed = await proxyReleaseReport({ ...base, request: request('/x'), id, format: 'md', version: '1', fetchImpl: upstream(502, null) });
    expect(failed.headers.get('location')).toBe(`${page}?notice=report-download-failed`);
    const missing = await proxyReleaseReport({ ...base, request: request('/x'), id, format: 'md', version: '1', fetchImpl: upstream(404, null) });
    expect(missing.headers.get('location')).toBe(page);
    const wrongName = await proxyReleaseReport({ ...base, request: request('/x'), id, format: 'md', version: '1', fetchImpl: upstream(200, 'x', { ...md, 'content-disposition': 'attachment; filename="../x.md"' }) });
    expect(wrongName.headers.get('location')).toBe(`${page}?notice=report-download-failed`);
    const tooBig = await proxyReleaseReport({ ...base, request: request('/x'), id, format: 'md', version: '1', fetchImpl: upstream(200, 'x', { ...md, 'content-length': String(MAX_REPORT_BYTES + 1) }) });
    expect(tooBig.headers.get('location')).toBe(`${page}?notice=report-download-failed`);
  });

  it('never calls the API with an invalid id, format or version', async () => {
    const fetchImpl = upstream(200, 'x', md);
    expect((await proxyReleaseReport({ ...base, request: request('/x'), id: '../x', format: 'md', version: '1', fetchImpl })).headers.get('location')).toBe('/releases');
    expect((await proxyReleaseReport({ ...base, request: request('/x'), id, format: 'html', version: '1', fetchImpl })).headers.get('location')).toBe(`/releases/${id}?notice=report-download-failed`);
    expect((await proxyReleaseReport({ ...base, request: request('/x'), id, format: 'md', version: '1;x', fetchImpl })).headers.get('location')).toBe(`/releases/${id}?notice=report-download-failed`);
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});

describe('proxyDeploymentLog (§5.9, §9.6)', () => {
  const ok = { 'content-type': 'text/plain; charset=utf-8', 'content-disposition': 'attachment; filename="deployment-production-rollback-0190a000.log"' };

  it('relays the log and returns failures to the page it came from', async () => {
    const response = await proxyDeploymentLog({ ...base, request: request(deploymentLogHref(id, { environmentId: env })), id, environmentId: env, releaseId: null, fetchImpl: upstream(200, 'log', ok) });
    expect(response.status).toBe(200);
    expect(deploymentLogHref(id, { environmentId: env })).toBe(`/api/deployments/${id}/log?environment=${env}`);
    const unavailable = await proxyDeploymentLog({
      ...base,
      request: request('/x'),
      id,
      environmentId: env,
      releaseId: null,
      fetchImpl: upstream(500, JSON.stringify({ error: { code: 'ARTIFACT_UNAVAILABLE', message: 'x' } }), { 'content-type': 'application/json' }),
    });
    expect(unavailable.headers.get('location')).toBe(`/environments/${env}?notice=log-unavailable`);
    const fromRelease = await proxyDeploymentLog({ ...base, request: request('/x'), id, environmentId: null, releaseId: env, fetchImpl: upstream(503, null) });
    expect(fromRelease.headers.get('location')).toBe(`/releases/${env}?notice=log-download-failed`);
    const bad = await proxyDeploymentLog({ ...base, request: request('/x'), id, environmentId: null, releaseId: null, fetchImpl: upstream(200, 'x', { ...ok, 'content-disposition': 'attachment; filename="pr-1-install-0190a000.log"' }) });
    expect(bad.headers.get('location')).toBe('/environments?notice=log-download-failed');
  });
});
