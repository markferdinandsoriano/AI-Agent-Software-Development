import { beforeEach, describe, expect, it, vi } from 'vitest';
import { taskOutputResponseSchema } from '@aico/shared';
import { apiGet } from '../api/client';
import { proxyRead } from './read-proxy';

vi.mock('../api/client', () => ({ apiGet: vi.fn() }));
const id = '0190a000-0000-7000-8000-0000000000aa';

beforeEach(() => vi.mocked(apiGet).mockReset());

describe('proxyRead', () => {
  it('refuses ids that are not uuids without calling the API', async () => {
    const response = await proxyRead(['../../auth/me'], '/x', taskOutputResponseSchema);
    expect(response.status).toBe(404);
    expect(apiGet).not.toHaveBeenCalled();
  });
  it('returns the parsed data with no-store', async () => {
    vi.mocked(apiGet).mockResolvedValue({ ok: true, data: { taskId: id }, sessionToken: null } as never);
    const response = await proxyRead([id], `/api/v1/x/${id}`, taskOutputResponseSchema);
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(await response.json()).toEqual({ taskId: id });
  });
  it('keeps the API status for errors and answers 503 when unreachable', async () => {
    vi.mocked(apiGet).mockResolvedValue({ ok: false, error: { status: 404, code: 'NOT_FOUND', message: 'No output.' } } as never);
    expect((await proxyRead([id], '/x', taskOutputResponseSchema)).status).toBe(404);
    vi.mocked(apiGet).mockResolvedValue({ ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: 'down' } } as never);
    expect((await proxyRead([id], '/x', taskOutputResponseSchema)).status).toBe(503);
  });
});
