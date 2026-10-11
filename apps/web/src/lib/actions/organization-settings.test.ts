import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { apiSend } from '../api/client';
import { updatePlanApprovalAction, updateQualityPolicyAction } from './organization-settings';
import { idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../api/client', () => ({ apiSend: vi.fn() }));

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
  vi.mocked(revalidatePath).mockReset();
});

describe('updatePlanApprovalAction (Phase 7 ux §5.2)', () => {
  it('sends requirePlanApproval only, reading the explicit hidden field', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await updatePlanApprovalAction(idleState, form({ requirePlanApproval: 'off' }))).toMatchObject({ status: 'success', message: 'Plan approval saved.' });
    expect(apiSend).toHaveBeenLastCalledWith('PATCH', '/api/v1/organization/settings', { requirePlanApproval: false }, expect.anything());
    await updatePlanApprovalAction(idleState, form({ requirePlanApproval: 'on' }));
    expect(apiSend).toHaveBeenLastCalledWith('PATCH', '/api/v1/organization/settings', { requirePlanApproval: true }, expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith('/settings/plans');
    expect(revalidatePath).toHaveBeenCalledWith('/approvals');
    expect(revalidatePath).not.toHaveBeenCalledWith('/budget');
  });

  it.each([
    ['FORBIDDEN', 403, 'Only the owner can change plan approval. Your role may have changed; reload the page.'],
    ['API_UNREACHABLE', 0, 'Can’t reach the API. Your change is still here; try again.'],
    ['VALIDATION_FAILED', 400, 'The settings couldn’t be saved. Reload the page and try again.'],
  ])('words %s and keeps the input', async (code, status, message) => {
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status, code, message: 'no' } } as never);
    expect(await updatePlanApprovalAction(idleState, form({ requirePlanApproval: 'on' }))).toMatchObject({
      status: 'error',
      message,
      values: { requirePlanApproval: 'on' },
    });
  });
});

describe('updateQualityPolicyAction (Phase 5 ux §11.3)', () => {
  const policyForm = (overrides: Record<string, string> = {}) =>
    form({ lint: 'on', audit: 'off', securityReview: 'on', qaReview: 'on', blockSeverity: 'critical', maxRemediationRounds: '0', ...overrides });

  it('always sends the whole policy object', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await updateQualityPolicyAction(idleState, policyForm())).toMatchObject({ status: 'success', message: 'Quality policy saved.' });
    expect(apiSend).toHaveBeenLastCalledWith(
      'PATCH',
      '/api/v1/organization/settings',
      { qualityPolicy: { v: 1, lint: true, audit: false, securityReview: true, qaReview: true, blockSeverity: 'critical', maxRemediationRounds: 0 } },
      expect.anything(),
    );
    expect(revalidatePath).toHaveBeenCalledWith('/settings/quality');
  });

  it('refuses tampered values before calling the API, keeping the input', async () => {
    expect(await updateQualityPolicyAction(idleState, policyForm({ blockSeverity: 'extreme', maxRemediationRounds: '9' }))).toMatchObject({
      status: 'error',
      fieldErrors: { blockSeverity: ['Choose one of the listed options.'], maxRemediationRounds: ['Choose one of the listed options.'] },
      values: { blockSeverity: 'extreme' },
    });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it.each([
    ['FORBIDDEN', 403, 'Only the owner can change the quality policy. Your role may have changed; reload the page.'],
    ['API_UNREACHABLE', 0, 'Can’t reach the API. Your changes are still here; try again.'],
  ])('words %s', async (code, status, message) => {
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status, code, message: 'no' } } as never);
    expect(await updateQualityPolicyAction(idleState, policyForm())).toMatchObject({ status: 'error', message });
  });
});
