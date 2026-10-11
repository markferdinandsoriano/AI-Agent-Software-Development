import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { DEFAULT_QUALITY_POLICY, DEFAULT_RELEASE_POLICY, type OrganizationSettings } from '@aico/shared';
import { apiGet, apiSend } from '../api/client';
import { freezeAction, liftFreezeAction, saveReleasePolicyAction, saveSchedulingAction, saveWindowsAction } from './release-settings';
import { idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../api/client', () => ({ apiGet: vi.fn(), apiSend: vi.fn() }));

const settings: OrganizationSettings = {
  dailyCostLimitUsd: null,
  requirePlanApproval: true,
  qualityPolicy: DEFAULT_QUALITY_POLICY,
  releasePolicy: { ...DEFAULT_RELEASE_POLICY, windows: [{ days: ['mon'], start: '22:00', end: '02:00' }] },
  maxConcurrentRunsPerProject: 2,
  maxConcurrentRuns: null,
};

function form(entries: [string, string][]) {
  const data = new FormData();
  for (const [key, value] of entries) data.append(key, value);
  return data;
}
const sent = () => vi.mocked(apiSend).mock.calls[0]?.[2] as Record<string, unknown>;

beforeEach(() => {
  vi.mocked(apiGet).mockReset().mockResolvedValue({ ok: true, data: settings, sessionToken: null } as never);
  vi.mocked(apiSend).mockReset().mockResolvedValue({ ok: true, data: settings, sessionToken: null } as never);
  vi.mocked(revalidatePath).mockReset();
});

describe('freeze (Phase 6 ux §14.3)', () => {
  it('freezes with a reason, replacing only the freeze in the stored policy', async () => {
    expect(await freezeAction(idleState, form([['reason', ' Launch week ']]))).toMatchObject({ status: 'success', message: 'Production deploys frozen.' });
    expect(sent()).toEqual({ releasePolicy: { ...settings.releasePolicy, freeze: { active: true, reason: 'Launch week' } } });
    expect(revalidatePath).toHaveBeenCalledWith('/settings/release');
    expect(revalidatePath).toHaveBeenCalledWith('/environments');
  });

  it('requires a reason up to 300 characters', async () => {
    const empty = await freezeAction(idleState, form([['reason', '']]));
    expect(empty.status === 'error' && empty.fieldErrors.reason).toEqual(['Required: say why, so members know when it ends.']);
    const long = await freezeAction(idleState, form([['reason', 'x'.repeat(301)]]));
    expect(long.status === 'error' && long.fieldErrors.reason).toEqual(['Must be at most 300 characters']);
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('lifts the freeze', async () => {
    expect(await liftFreezeAction(idleState, form([]))).toMatchObject({ status: 'success', message: 'Freeze lifted. Waiting production deploys start now.' });
    expect(sent()).toEqual({ releasePolicy: { ...settings.releasePolicy, freeze: { active: false, reason: null } } });
  });
});

describe('saveReleasePolicyAction (§14.4)', () => {
  it('sends the whole policy with the freeze and windows kept', async () => {
    const result = await saveReleasePolicyAction(
      idleState,
      form([
        ['enabled', 'on'],
        ['productionApproval', 'always'],
        ['approverRole', 'OWNER'],
        ['separationOfDuties', 'off'],
        ['securityReview', 'on'],
        ['qaVerification', 'off'],
        ['maxFixRounds', '2'],
      ]),
    );
    expect(result).toMatchObject({ status: 'success', message: 'Release policy saved.' });
    expect(sent()).toEqual({
      releasePolicy: { ...settings.releasePolicy, enabled: true, productionApproval: 'always', approverRole: 'OWNER', separationOfDuties: false, securityReview: true, qaVerification: false, maxFixRounds: 2 },
    });
  });

  it('words tampered values and NOT_ENOUGH_APPROVERS', async () => {
    const bad = await saveReleasePolicyAction(idleState, form([['productionApproval', 'sometimes'], ['approverRole', 'ADMIN'], ['maxFixRounds', '1']]));
    expect(bad.status === 'error' && bad.fieldErrors.productionApproval).toEqual(['Choose one of the listed options.']);
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status: 409, code: 'NOT_ENOUGH_APPROVERS', message: 'x' } } as never);
    const sod = await saveReleasePolicyAction(idleState, form([['productionApproval', 'risk_accepted'], ['approverRole', 'ADMIN'], ['separationOfDuties', 'on'], ['maxFixRounds', '1']]));
    expect(sod.status === 'error' && sod.fieldErrors.separationOfDuties?.[0]).toContain('Separation of duties needs at least two members');
  });
});

describe('saveWindowsAction (§14.5)', () => {
  it('saves the rows in order, or [] when every row was removed', async () => {
    await saveWindowsAction(
      idleState,
      form([
        ['windowCount', '2'],
        ['windows.0.days', 'tue'],
        ['windows.0.days', 'mon'],
        ['windows.0.start', '22:00'],
        ['windows.0.end', '02:00'],
        ['windows.1.days', 'sat'],
        ['windows.1.start', '09:00'],
        ['windows.1.end', '12:00'],
      ]),
    );
    expect(sent()).toEqual({
      releasePolicy: {
        ...settings.releasePolicy,
        windows: [
          { days: ['mon', 'tue'], start: '22:00', end: '02:00' },
          { days: ['sat'], start: '09:00', end: '12:00' },
        ],
      },
    });
    vi.mocked(apiSend).mockClear();
    expect(await saveWindowsAction(idleState, form([['windowCount', '0']]))).toMatchObject({ status: 'success', message: 'Deploy windows saved.' });
    expect(sent()).toEqual({ releasePolicy: { ...settings.releasePolicy, windows: [] } });
  });

  it('validates each row', async () => {
    const result = await saveWindowsAction(
      idleState,
      form([
        ['windowCount', '2'],
        ['windows.0.start', '22:00'],
        ['windows.0.end', '22:00'],
        ['windows.1.days', 'mon'],
        ['windows.1.start', '9am'],
        ['windows.1.end', '10:00'],
      ]),
    );
    expect(result.status === 'error' && result.fieldErrors).toEqual({
      'windows.0.days': ['Choose at least one day.'],
      'windows.0.end': ['End must differ from start. To allow any time, remove every window.'],
      'windows.1.start': ['Enter a time as HH:MM.'],
    });
    expect(apiSend).not.toHaveBeenCalled();
  });
});

describe('saveSchedulingAction (§15)', () => {
  it('saves both caps; an empty organization cap means no limit', async () => {
    expect(await saveSchedulingAction(idleState, form([['maxConcurrentRunsPerProject', '3'], ['maxConcurrentRuns', '']]))).toMatchObject({ status: 'success', message: 'Scheduling saved.' });
    expect(sent()).toEqual({ maxConcurrentRunsPerProject: 3, maxConcurrentRuns: null });
    const bad = await saveSchedulingAction(idleState, form([['maxConcurrentRunsPerProject', '99'], ['maxConcurrentRuns', '']]));
    expect(bad).toMatchObject({ status: 'error', message: 'Choose one of the listed options.' });
  });
});
