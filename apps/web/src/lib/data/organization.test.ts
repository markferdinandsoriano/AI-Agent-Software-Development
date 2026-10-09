import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiGet } from '../api/client';
import { loadOrganization } from './organization';

vi.mock('../api/client', () => ({ apiGet: vi.fn() }));

const ok = <T,>(data: T) => ({ ok: true as const, data, sessionToken: null });

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
});

function mockApi(agentPages: { items: unknown[]; nextCursor: string | null }[]) {
  let page = 0;
  vi.mocked(apiGet).mockImplementation(async (path: string) => {
    if (path.startsWith('/api/v1/departments')) return ok({ items: [] }) as never;
    return ok(agentPages[Math.min(page++, agentPages.length - 1)]) as never;
  });
}

describe('loadOrganization', () => {
  it('is not truncated when the agent list ends', async () => {
    mockApi([{ items: [], nextCursor: 'c1' }, { items: [], nextCursor: null }]);
    const result = await loadOrganization();
    expect(result.ok && result.data.agentsTruncated).toBe(false);
  });

  it('flags truncation when the 10-page cap stops with a cursor left', async () => {
    mockApi([{ items: [], nextCursor: 'more' }]);
    const result = await loadOrganization();
    expect(result.ok && result.data.agentsTruncated).toBe(true);
    expect(vi.mocked(apiGet).mock.calls.filter(([path]) => path.startsWith('/api/v1/agents'))).toHaveLength(10);
  });
});
