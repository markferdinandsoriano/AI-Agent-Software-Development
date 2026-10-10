import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { apiSend } from '../api/client';
import { updateLimitsAction, updateQualityPolicyAction } from './organization-settings';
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

describe('updateLimitsAction', () => {
  it('always sends both fields; an empty limit means no limit and an unchecked switch means off', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await updateLimitsAction(idleState, form({ dailyCostLimitUsd: '  ' }))).toMatchObject({ status: 'success', message: 'Limits saved.' });
    expect(apiSend).toHaveBeenLastCalledWith('PATCH', '/api/v1/organization/settings', { dailyCostLimitUsd: null, requirePlanApproval: false }, expect.anything());
    await updateLimitsAction(idleState, form({ dailyCostLimitUsd: '25.50', requirePlanApproval: 'on' }));
    expect(apiSend).toHaveBeenLastCalledWith('PATCH', '/api/v1/organization/settings', { dailyCostLimitUsd: '25.50', requirePlanApproval: true }, expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith('/budget');
    expect(revalidatePath).toHaveBeenCalledWith('/approvals');
  });

  it('explains an invalid amount and keeps the input', async () => {
    const state = await updateLimitsAction(idleState, form({ dailyCostLimitUsd: '12.345', requirePlanApproval: 'on' }));
    expect(state).toMatchObject({
      status: 'error',
      fieldErrors: { dailyCostLimitUsd: ['Enter an amount in dollars with up to 2 decimal places, for example 25 or 25.50.'] },
      values: { dailyCostLimitUsd: '12.345', requirePlanApproval: 'on' },
    });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('words role and reachability errors', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status: 403, code: 'FORBIDDEN', message: 'no' } } as never);
    expect(await updateLimitsAction(idleState, form({ dailyCostLimitUsd: '10' }))).toMatchObject({
      message: 'Only the owner can change limits. Your role may have changed; reload the page.',
    });
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: 'no' } } as never);
    expect(await updateLimitsAction(idleState, form({ dailyCostLimitUsd: '10' }))).toMatchObject({
      message: 'Can’t reach the API. Your changes are still here; try again.',
      values: { dailyCostLimitUsd: '10' },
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
