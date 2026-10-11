import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { apiSend, apiSendNoContent } from '../api/client';
import {
  addMcpServerAction,
  createImportAction,
  deleteMcpConnectionAction,
  previewImportAction,
  replaceMcpTokenAction,
  setMcpConnectionEnabledAction,
  syncBoardAction,
  testMcpConnectionAction,
} from './integrations';
import { idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('../api/client', () => ({ apiSend: vi.fn(), apiSendNoContent: vi.fn() }));

const id = '0190a000-0000-7000-8000-0000000000aa';
const boardId = '0190a000-0000-7000-8000-0000000000bb';
const itemA = '0190a000-0000-7000-8000-0000000000c1';
const itemB = '0190a000-0000-7000-8000-0000000000c2';
const key = '0190a000-0000-4000-8000-0000000000dd';
const TOKEN = 'tok_secret_123456';

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [name, value] of Object.entries(fields)) data.set(name, value);
  return data;
}
const bearer = (over: Record<string, string> = {}) =>
  form({ preset: 'custom', name: 'Board', url: 'https://mcp.example.com/mcp', authType: 'bearer', token: TOKEN, ...over });
const fail = (code: string, details?: unknown, status = 409) =>
  ({ ok: false, error: { status, code, message: 'API says no', details } }) as never;

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
  vi.mocked(apiSendNoContent).mockReset();
  vi.mocked(revalidatePath).mockReset();
  vi.mocked(redirect).mockReset();
});

describe('addMcpServerAction', () => {
  it.each([
    [{ preset: '' }, 'preset', 'Choose a server, or “Another server”.'],
    [{ name: '  ' }, 'name', 'Enter a name.'],
    [{ name: 'x'.repeat(61) }, 'name', 'Use at most 60 characters.'],
    [{ url: '' }, 'url', 'Enter the server’s URL.'],
    [{ url: 'http://mcp.example.com' }, 'url', 'Use an https:// address. This platform doesn’t connect over plain http.'],
    [{ url: 'https://u:p@mcp.example.com' }, 'url', 'Remove the user name and password from the address. Put the token in “API token” instead.'],
    [{ url: 'https://mcp.example.com/#x' }, 'url', 'Remove the part after “#”.'],
    [{ url: `https://mcp.example.com/${'a'.repeat(2000)}` }, 'url', 'Use at most 2,000 characters.'],
    [{ token: '' }, 'token', 'Paste the API token. For safety, paste it again.'],
    [{ token: 'short' }, 'token', 'A token is between 8 and 4,000 characters. Check that it was pasted whole. For safety, paste it again.'],
  ])('checks %j before calling the API', async (over, field, message) => {
    const state = await addMcpServerAction(idleState, bearer(over));
    expect(state).toMatchObject({ status: 'error', fieldErrors: { [field]: [message] } });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('never echoes the token or client secret back, and keeps the other values', async () => {
    const state = await addMcpServerAction(idleState, bearer({ name: '' }));
    expect(state.status === 'error' && state.values).toMatchObject({ url: 'https://mcp.example.com/mcp', authType: 'bearer' });
    expect(JSON.stringify(state)).not.toContain(TOKEN);
    const oauth = await addMcpServerAction(idleState, form({ preset: '', name: 'n', url: 'https://a.example', authType: 'oauth', clientId: 'cid', clientSecret: 'secret-xyz-123' }));
    expect(JSON.stringify(oauth)).not.toContain('secret-xyz-123');
  });

  it('adds a bearer server and returns the new row for focus and the announcement', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { id, name: 'Board' } } as never);
    const state = await addMcpServerAction(idleState, bearer());
    expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/mcp-connections', { name: 'Board', url: 'https://mcp.example.com/mcp', authType: 'bearer', token: TOKEN }, expect.anything());
    expect(state).toMatchObject({ status: 'success', message: 'Board added. Checking the connection…', data: { connectionId: id } });
    expect(revalidatePath).toHaveBeenCalledWith('/mcp');
    expect(redirect).not.toHaveBeenCalled();
  });

  it('sends OAuth without a token and continues on the server page', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { id, name: 'ClickUp' } } as never);
    await addMcpServerAction(idleState, form({ preset: 'clickup', name: 'ClickUp', url: 'https://mcp.clickup.com/mcp', authType: 'oauth', token: TOKEN, clientId: '', clientSecret: '' }));
    expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/mcp-connections', { name: 'ClickUp', url: 'https://mcp.clickup.com/mcp', authType: 'oauth' }, expect.anything());
    expect(redirect).toHaveBeenCalledWith(`/mcp/${id}?signin=started`);
  });

  it.each([
    [fail('CONFLICT', { reason: 'name_taken' }), { fieldErrors: { name: ['Another server already has this name. Choose a different one.'] } }],
    [fail('CONFLICT', { reason: 'connection_limit' }), { message: 'This organization already has 20 servers, the most allowed. Delete one first.' }],
    [fail('SERVICE_UNAVAILABLE', { reason: 'credential_key_missing' }, 503), { message: expect.stringContaining('INTEGRATION_CREDENTIALS_KEY') }],
    [fail('FORBIDDEN', undefined, 403), { message: 'Only owners and admins can add servers. Your role may have changed; reload the page.' }],
    [fail('API_UNREACHABLE', undefined, 0), { message: 'Can’t reach the API. Nothing was saved; try again.' }],
  ])('words API errors (%#)', async (result, expected) => {
    vi.mocked(apiSend).mockResolvedValue(result);
    expect(await addMcpServerAction(idleState, bearer())).toMatchObject({ status: 'error', ...expected });
  });
});

describe('server page actions', () => {
  it('reports an already queued test', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { enqueued: false } } as never);
    const state = await testMcpConnectionAction(idleState, form({ connectionId: id }));
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/mcp-connections/${id}/test`, undefined, expect.anything());
    expect(state).toMatchObject({ status: 'success', data: { enqueued: 'false' } });
  });

  it('words a disabled connection', async () => {
    vi.mocked(apiSend).mockResolvedValue(fail('CONFLICT', { reason: 'connection_disabled' }));
    expect(await testMcpConnectionAction(idleState, form({ connectionId: id }))).toMatchObject({
      message: 'This server is disabled. Enable it first. The page has been refreshed.',
    });
  });

  it('replaces the token with a PATCH and never returns it', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { id } } as never);
    const state = await replaceMcpTokenAction(idleState, form({ connectionId: id, token: TOKEN }));
    expect(apiSend).toHaveBeenCalledWith('PATCH', `/api/v1/mcp-connections/${id}`, { token: TOKEN }, expect.anything());
    expect(state).toMatchObject({ status: 'success', message: 'Token replaced. Checking the connection…' });
    expect(JSON.stringify(state)).not.toContain(TOKEN);
  });

  it('words a token replacement on an OAuth server', async () => {
    vi.mocked(apiSend).mockResolvedValue(fail('VALIDATION_FAILED', { reason: 'not_bearer' }, 400));
    expect(await replaceMcpTokenAction(idleState, form({ connectionId: id, token: TOKEN }))).toMatchObject({
      message: 'This server uses OAuth sign-in, so it has no token to replace. Use Sign in again.',
    });
  });

  it('disables and enables', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { id } } as never);
    await setMcpConnectionEnabledAction(idleState, form({ connectionId: id, enabled: 'false' }));
    expect(apiSend).toHaveBeenCalledWith('PATCH', `/api/v1/mcp-connections/${id}`, { enabled: false }, expect.anything());
  });

  it('deletes only with the exact typed name, and treats 404 as deleted', async () => {
    for (const typed of ['', '   ']) {
      expect(await deleteMcpConnectionAction(idleState, form({ connectionId: id, name: 'ClickUp', confirmName: typed }))).toMatchObject({
        status: 'error',
        fieldErrors: { confirmName: ['That doesn’t match. Type ClickUp exactly.'] },
      });
    }
    expect(await deleteMcpConnectionAction(idleState, form({ connectionId: id, name: 'ClickUp' }))).toMatchObject({
      fieldErrors: { confirmName: ['That doesn’t match. Type ClickUp exactly.'] },
    });
    expect(await deleteMcpConnectionAction(idleState, form({ connectionId: id, name: 'ClickUp', confirmName: 'clickup' }))).toMatchObject({
      fieldErrors: { confirmName: ['That doesn’t match. Type ClickUp exactly.'] },
    });
    expect(apiSendNoContent).not.toHaveBeenCalled();
    vi.mocked(apiSendNoContent).mockResolvedValue(fail('NOT_FOUND', undefined, 404));
    await deleteMcpConnectionAction(idleState, form({ connectionId: id, name: 'ClickUp', confirmName: '  ClickUp ' }));
    expect(apiSendNoContent).toHaveBeenCalledWith('DELETE', `/api/v1/mcp-connections/${id}`);
    expect(redirect).toHaveBeenCalledWith('/mcp?notice=mcp-server-deleted');
  });

  it('refreshes a board and says when it was already queued', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { enqueued: false } } as never);
    expect(await syncBoardAction(boardId, id)).toEqual({ ok: true, enqueued: false });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/external-boards/${boardId}/sync`, undefined, expect.anything());
    expect(await syncBoardAction('nope')).toMatchObject({ ok: false });
  });
});

describe('import actions', () => {
  const importForm = (over: Record<string, string> = {}) =>
    form({ boardId, itemIds: `${itemA},${itemB}`, projectName: 'Sprint 12', note: ' Ship it ', idempotencyKey: key, ...over });

  it('previews without the project name', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { brief: 'B', length: 1, max: 20000, tooLarge: false, clippedCount: 0 } } as never);
    const outcome = await previewImportAction({ boardId, itemIds: [itemA], note: '' });
    expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/imports/preview', { boardId, itemIds: [itemA] }, expect.anything());
    expect(outcome).toMatchObject({ ok: true, preview: { brief: 'B' } });
  });

  it('sends the idempotency key in the body and goes to the new project', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { id } } as never);
    await createImportAction(idleState, importForm());
    expect(apiSend).toHaveBeenCalledWith(
      'POST',
      '/api/v1/imports',
      { boardId, itemIds: [itemA, itemB], projectName: 'Sprint 12', note: 'Ship it', idempotencyKey: key },
      expect.anything(),
    );
    expect(redirect).toHaveBeenCalledWith(`/projects/${id}?notice=project-imported`);
  });

  it('checks the project name first', async () => {
    expect(await createImportAction(idleState, importForm({ projectName: ' ' }))).toMatchObject({ fieldErrors: { projectName: ['Enter a name.'] } });
    expect(await createImportAction(idleState, importForm({ projectName: 'x'.repeat(121) }))).toMatchObject({
      fieldErrors: { projectName: ['Use at most 120 characters.'] },
    });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it.each([
    [
      fail('NOT_FOUND', { reason: 'items_not_found', missingCount: 1, missingItemIds: [itemB] }, 404),
      { details: { reason: 'items_not_found', missingItemIds: itemB, missingCount: '1' } },
    ],
    [fail('VALIDATION_FAILED', { reason: 'brief_too_large', length: 21000, max: 20000 }, 400), { details: { reason: 'brief_too_large' }, message: expect.stringContaining('21,000 characters') }],
    [fail('NO_CEO_AGENT', undefined, 409), { link: { href: '/organization/agents/new', label: 'Register agent' } }],
    [fail('TOO_MANY_ACTIVE_PROJECTS', { limit: 5 }), { message: 'You already have 5 open projects (in progress, paused or cancelling). Finish or cancel one before starting another.' }],
    [fail('CONFLICT', { reason: 'idempotency_key_reused' }), { details: { reason: 'idempotency_key_reused' } }],
    [fail('CONFLICT', { reason: 'no_board_provider' }), { link: { href: '/tasks/import', label: 'Choose another board' } }],
    [fail('API_UNREACHABLE', undefined, 0), { message: 'Can’t reach the API. Nothing was created yet; your name and note are still here. Try again.' }],
  ])('words import errors (%#) and keeps the name and note', async (result, expected) => {
    vi.mocked(apiSend).mockResolvedValue(result);
    const state = await createImportAction(idleState, importForm());
    expect(state).toMatchObject({ status: 'error', values: { projectName: 'Sprint 12', note: ' Ship it ' }, ...expected });
    expect(redirect).not.toHaveBeenCalled();
  });
});
