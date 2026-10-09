import { beforeEach, describe, expect, it, vi } from 'vitest';

const cookieDelete = vi.fn();
const apiSendNoContent = vi.fn();
vi.mock('next/headers', () => ({ cookies: async () => ({ delete: cookieDelete, set: vi.fn() }) }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (to: string) => {
    throw new Error(`REDIRECT:${to}`);
  },
}));
vi.mock('../api/client', () => ({ apiSend: vi.fn(), apiSendNoContent: (...args: unknown[]) => apiSendNoContent(...args) }));

import { loginAction, logoutAction } from './auth';
import { idleState } from './state';

beforeEach(() => {
  cookieDelete.mockClear();
  apiSendNoContent.mockReset();
});

describe('logoutAction', () => {
  it('clears the session cookie even when the API returns an error', async () => {
    apiSendNoContent.mockResolvedValue({ ok: false, error: { status: 500, code: 'INTERNAL', message: 'boom' } });
    await expect(logoutAction(new FormData())).rejects.toThrow('REDIRECT:/login');
    expect(cookieDelete).toHaveBeenCalledWith('aico_session');
  });

  it('clears the cookie when the API is unreachable', async () => {
    apiSendNoContent.mockResolvedValue({ ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: 'x' } });
    await expect(logoutAction(new FormData())).rejects.toThrow('REDIRECT:/login');
    expect(cookieDelete).toHaveBeenCalledTimes(1);
  });
});

describe('malformed submissions', () => {
  it('returns an error state instead of throwing a TypeError', async () => {
    const state = await loginAction(idleState, 'nope' as unknown as FormData);
    expect(state).toMatchObject({ status: 'error' });
  });
  it('throws a clean error for void actions', async () => {
    await expect(logoutAction(undefined as unknown as FormData)).rejects.toThrow(/could not be read/);
  });
});
