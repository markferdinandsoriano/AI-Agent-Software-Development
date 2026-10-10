import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { apiSend } from '../api/client';
import { resolveDefectAction } from './defects';
import { idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../api/client', () => ({ apiSend: vi.fn() }));

const defectId = '0190a000-0000-7000-8000-0000000000aa';
const projectId = '0190a000-0000-7000-8000-0000000000bb';
const pullRequestId = '0190a000-0000-7000-8000-0000000000cc';

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries({ defectId, projectId, pullRequestId, ...fields })) data.set(key, value);
  return data;
}
const failWith = (code: string, status: number, details?: unknown) =>
  vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status, code, message: 'API says no', details } } as never);

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
  vi.mocked(revalidatePath).mockReset();
});

describe('resolveDefectAction (Phase 5 ux §6.5)', () => {
  it('validates the decision and the reason with the shared schema, keeping the input', async () => {
    expect(await resolveDefectAction(idleState, form({ reason: 'Fine.' }))).toMatchObject({
      status: 'error',
      fieldErrors: { status: ['Choose accept the risk or won’t fix.'] },
      values: { reason: 'Fine.' },
    });
    expect(await resolveDefectAction(idleState, form({ status: 'accepted', reason: '  ' }))).toMatchObject({ fieldErrors: { reason: ['Required'] } });
    expect(await resolveDefectAction(idleState, form({ status: 'accepted', reason: 'x'.repeat(1001) }))).toMatchObject({
      fieldErrors: { reason: ['Must be at most 1000 characters'] },
    });
    expect(await resolveDefectAction(idleState, form({ status: 'fixed', reason: 'ok' }))).toMatchObject({ fieldErrors: { status: ['Choose accept the risk or won’t fix.'] } });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('records the decision and revalidates the defect, its pull request and project', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await resolveDefectAction(idleState, form({ status: 'wont_fix', reason: ' Not real. ' }))).toMatchObject({ status: 'success' });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/defects/${defectId}/resolution`, { status: 'wont_fix', reason: 'Not real.' }, expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith('/defects', 'layout');
    expect(revalidatePath).toHaveBeenCalledWith(`/pull-requests/${pullRequestId}`);
    expect(revalidatePath).toHaveBeenCalledWith(`/projects/${projectId}`);
  });

  it.each([
    ['DEFECT_DECIDED_BY_APPROVAL', 409, undefined, 'This defect is blocking, so it can only be decided with the quality gate. The page has been refreshed.'],
    ['CONFLICT', 409, { reason: 'defect_already_resolved' }, 'This defect was already resolved by someone else or by a review. The page has been refreshed.'],
    ['FORBIDDEN', 403, undefined, 'Only owners and admins can resolve defects. Your role may have changed; reload the page.'],
    ['API_UNREACHABLE', 0, undefined, 'Can’t reach the API. Nothing was saved; your reason is still here.'],
    ['NOT_FOUND', 404, undefined, 'This defect no longer exists, or it belongs to another organization.'],
  ])('words %s and keeps the reason', async (code, status, details, message) => {
    failWith(code, status, details);
    expect(await resolveDefectAction(idleState, form({ status: 'accepted', reason: 'Known.' }))).toMatchObject({ status: 'error', message, values: { reason: 'Known.' } });
  });
});
