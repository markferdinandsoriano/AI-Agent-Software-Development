import { beforeEach, describe, expect, it, vi } from 'vitest';
import { idleState } from './state';
import { acceptInvitationAction, createInvitationAction } from './invitations';

const apiSend = vi.fn();
const apiGet = vi.fn();
vi.mock('../api/client', () => ({
  apiSend: (...args: unknown[]) => apiSend(...args),
  apiGet: (...args: unknown[]) => apiGet(...args),
  apiSendNoContent: vi.fn(),
}));
vi.mock('../session-cookie', () => ({ setSessionCookie: vi.fn() }));
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
}));

const TOKEN = 'abcdefghijklmnopqrstuvwxyz012345';
const form = (fields: Record<string, string>) => {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
};

beforeEach(() => {
  apiSend.mockReset();
  apiGet.mockReset();
});

describe('acceptInvitationAction', () => {
  it('never echoes the token back in the returned values', async () => {
    apiSend.mockResolvedValue({ ok: false, error: { status: 410, code: 'INVITATION_INVALID', message: 'No longer valid.' } });
    const state = await acceptInvitationAction(idleState, form({ token: TOKEN, name: 'Ada', password: 'a-long-enough-password' }));
    expect(state).toMatchObject({ status: 'error', message: 'No longer valid.' });
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    expect(JSON.stringify(state)).not.toContain('a-long-enough-password');
  });

  it('redirects home with the allowlisted notice on success', async () => {
    apiSend.mockResolvedValue({ ok: true, data: { organizationId: 'o' }, sessionToken: 'session' });
    await expect(acceptInvitationAction(idleState, form({ token: TOKEN, name: 'Ada', password: 'a-long-enough-password' }))).rejects.toThrow(
      'REDIRECT:/?notice=invitation-accepted',
    );
  });
});

describe('createInvitationAction', () => {
  const created = { ok: true, data: { invitation: { email: 'a@example.com' }, acceptPath: '/invite/x' } };

  it('says so when it replaces a pending invitation for the same email', async () => {
    apiGet.mockResolvedValue({ ok: true, data: { items: [{ email: 'a@example.com', status: 'PENDING' }] } });
    apiSend.mockResolvedValue(created);
    const state = await createInvitationAction(idleState, form({ email: 'a@example.com', role: 'VIEWER' }));
    expect(state).toMatchObject({ status: 'success' });
    expect(state.status === 'success' && state.message).toContain('earlier pending invitation');
  });

  it('stays quiet when nothing was pending', async () => {
    apiGet.mockResolvedValue({ ok: true, data: { items: [{ email: 'a@example.com', status: 'REVOKED' }] } });
    apiSend.mockResolvedValue(created);
    const state = await createInvitationAction(idleState, form({ email: 'a@example.com', role: 'VIEWER' }));
    expect(state.status === 'success' && state.message).toBe('Invitation created for a@example.com.');
  });
});
