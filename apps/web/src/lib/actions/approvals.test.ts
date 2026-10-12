import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { NULL_CHARACTER_MESSAGE } from '@aico/shared';
import { apiSend } from '../api/client';
import { approvePlanAction, approveProductionAction, rejectPlanAction, rejectProductionAction } from './approvals';
import { idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../api/client', () => ({ apiSend: vi.fn() }));

const approvalId = '0190a000-0000-7000-8000-0000000000aa';
const projectId = '0190a000-0000-7000-8000-0000000000bb';

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const failWith = (code: string, status = 409) =>
  vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status, code, message: 'API says no' } } as never);

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
  vi.mocked(revalidatePath).mockReset();
});

describe('approvePlanAction', () => {
  it('approves and revalidates the approvals, project and board', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await approvePlanAction(idleState, form({ approvalId, projectId }))).toMatchObject({ status: 'success', announced: true });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/approvals/${approvalId}/approve`, undefined, expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith('/approvals');
    expect(revalidatePath).toHaveBeenCalledWith(`/projects/${projectId}`);
    expect(revalidatePath).toHaveBeenCalledWith('/tasks');
  });

  it.each([
    ['APPROVAL_ALREADY_DECIDED', 409, 'This plan was already decided, or its project was cancelled. The page has been refreshed.'],
    ['FORBIDDEN', 403, 'Only owners and admins can decide plans. Your role may have changed; reload the page.'],
    ['API_UNREACHABLE', 0, 'Can’t reach the API. Nothing was decided; try again.'],
    ['NOT_FOUND', 404, 'This approval no longer exists. The page has been refreshed.'],
  ])('words %s', async (code, status, message) => {
    failWith(code, status);
    expect(await approvePlanAction(idleState, form({ approvalId, projectId }))).toMatchObject({ status: 'error', message });
  });
});

describe('technical-plan decisions (Phase 4 ux §6.5)', () => {
  it.each([
    ['APPROVAL_ALREADY_DECIDED', 409, 'This technical plan was already decided, or its project was cancelled. The page has been refreshed.'],
    ['FORBIDDEN', 403, 'Only owners and admins can decide technical plans. Your role may have changed; reload the page.'],
    ['NOT_FOUND', 404, 'This approval no longer exists. The page has been refreshed.'],
  ])('words %s for a technical plan', async (code, status, message) => {
    failWith(code, status);
    expect(await approvePlanAction(idleState, form({ approvalId, projectId, kind: 'technical_plan' }))).toMatchObject({ status: 'error', message });
    expect(await rejectPlanAction(idleState, form({ approvalId, projectId, kind: 'technical_plan', reason: 'Too broad.' }))).toMatchObject({ status: 'error', message });
  });
  it('revalidates the repositories too', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    await approvePlanAction(idleState, form({ approvalId, projectId, kind: 'technical_plan' }));
    expect(revalidatePath).toHaveBeenCalledWith('/repositories');
  });
});

describe('rejectPlanAction', () => {
  it('validates the reason with the shared schema and keeps it', async () => {
    expect(await rejectPlanAction(idleState, form({ approvalId, projectId, reason: '   ' }))).toMatchObject({
      status: 'error',
      fieldErrors: { reason: ['Required'] },
      values: { reason: '   ' },
    });
    expect(await rejectPlanAction(idleState, form({ approvalId, projectId, reason: 'x'.repeat(1001) }))).toMatchObject({
      fieldErrors: { reason: ['Must be at most 1000 characters'] },
    });
    expect(await rejectPlanAction(idleState, form({ approvalId, projectId, reason: 'a\u0000b' }))).toMatchObject({
      fieldErrors: { reason: [NULL_CHARACTER_MESSAGE] },
    });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('rejects with the trimmed reason', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await rejectPlanAction(idleState, form({ approvalId, projectId, reason: '  Too broad.  ' }))).toMatchObject({ status: 'success' });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/approvals/${approvalId}/reject`, { reason: 'Too broad.' }, expect.anything());
  });

  it('keeps the reason when the API cannot be reached', async () => {
    failWith('API_UNREACHABLE', 0);
    expect(await rejectPlanAction(idleState, form({ approvalId, projectId, reason: 'Too broad.' }))).toMatchObject({
      message: 'Can’t reach the API. Nothing was decided; try again.',
      values: { reason: 'Too broad.' },
    });
  });
});

describe('quality-gate decisions (Phase 5 ux §7.3–7.4)', () => {
  const pullRequestId = '0190a000-0000-7000-8000-0000000000cc';
  const gate = (fields: Record<string, string> = {}) => form({ approvalId, projectId, pullRequestId, kind: 'quality_gate', ...fields });

  it('requires a reason to accept, and sends it', async () => {
    expect(await approvePlanAction(idleState, gate({ reason: ' ' }))).toMatchObject({ status: 'error', fieldErrors: { reason: ['Required'] } });
    expect(apiSend).not.toHaveBeenCalled();
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await approvePlanAction(idleState, gate({ reason: ' Known risk. ' }))).toMatchObject({ status: 'success' });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/approvals/${approvalId}/approve`, { reason: 'Known risk.' }, expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith(`/pull-requests/${pullRequestId}`);
    expect(revalidatePath).toHaveBeenCalledWith('/defects', 'layout');
  });

  it.each([
    ['APPROVAL_ALREADY_DECIDED', 409, 'This quality gate was already decided, or its project was cancelled. The page has been refreshed.'],
    ['FORBIDDEN', 403, 'Only owners and admins can decide quality gates. Your role may have changed; reload the page.'],
    ['API_UNREACHABLE', 0, 'Can’t reach the API. Nothing was decided; your reason is still here.'],
    ['NOT_FOUND', 404, 'This approval no longer exists. The page has been refreshed.'],
  ])('words %s and keeps the reason', async (code, status, message) => {
    failWith(code, status);
    expect(await approvePlanAction(idleState, gate({ reason: 'Fine.' }))).toMatchObject({ status: 'error', message, values: { reason: 'Fine.' } });
    expect(await rejectPlanAction(idleState, gate({ reason: 'No.' }))).toMatchObject({ status: 'error', message, values: { reason: 'No.' } });
  });

  it('shows a 400 for a missing reason as a field error on Reason', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status: 400, code: 'VALIDATION_FAILED', message: 'A reason is required.' } } as never);
    expect(await approvePlanAction(idleState, gate({ reason: 'ok' }))).toMatchObject({ status: 'error', fieldErrors: { reason: ['Required'] } });
  });
});

describe('production release decisions (Phase 6 ux §10.4)', () => {
  const releaseId = '0190a000-0000-7000-8000-0000000000cc';
  const base = { approvalId, projectId, releaseId, approverRole: 'ADMIN' };

  it('approves without a reason when nothing blocking is accepted, and revalidates the delivery pages', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await approveProductionAction(idleState, form({ ...base, accepts: '0', reason: '' }))).toMatchObject({ status: 'success' });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/approvals/${approvalId}/approve`, undefined, expect.anything());
    for (const path of ['/approvals', `/releases/${releaseId}`, '/releases', '/environments', `/projects/${projectId}`, '/']) expect(revalidatePath).toHaveBeenCalledWith(path);
  });

  it('sends an optional reason when given, and requires one when blocking defects are accepted', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    await approveProductionAction(idleState, form({ ...base, accepts: '0', reason: 'Fine' }));
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/approvals/${approvalId}/approve`, { reason: 'Fine' }, expect.anything());
    vi.mocked(apiSend).mockReset();
    const missing = await approveProductionAction(idleState, form({ ...base, accepts: '1', reason: ' ' }));
    expect(missing.status === 'error' && missing.fieldErrors.reason).toEqual(['Required: you’re accepting blocking defects.']);
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('maps separation of duties and keeps the reason', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status: 409, code: 'SEPARATION_OF_DUTIES', message: 'x', details: { reason: 'accepted_risk_in_scope' } } } as never);
    expect(await approveProductionAction(idleState, form({ ...base, accepts: '0', reason: 'ok' }))).toMatchObject({
      status: 'error',
      message: 'You accepted a risk included in this release, so another owner or admin must approve it. You can still reject it.',
      values: expect.objectContaining({ reason: 'ok' }),
    });
  });

  it('rejects with a required reason', async () => {
    const missing = await rejectProductionAction(idleState, form({ ...base, reason: '' }));
    expect(missing.status).toBe('error');
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await rejectProductionAction(idleState, form({ ...base, reason: 'Not now' }))).toMatchObject({ status: 'success' });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/approvals/${approvalId}/reject`, { reason: 'Not now' }, expect.anything());
  });
});
