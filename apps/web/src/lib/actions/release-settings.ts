'use server';

import { revalidatePath } from 'next/cache';
import {
  APPROVER_ROLES,
  organizationSettingsSchema,
  PRODUCTION_APPROVAL_MODES,
  type ReleasePolicyDto,
  releasePolicySchema,
  releaseWindowSchema,
  updateOrganizationSettingsBodySchema,
  WEEKDAYS,
} from '@aico/shared';
import { apiGet, apiSend } from '../api/client';
import { releasePolicyErrorState, schedulingErrorState } from '../releases/errors';
import { type ActionState, BAD_SUBMISSION, formErrorState, formText, formValues } from './state';

/**
 * Release and Scheduling settings (Phase 6 ux §14–15, V-21). The API takes the release policy whole (REQ-14), so each
 * of the three release forms reads the stored policy and replaces only its own part before the PATCH. A stale read can
 * only be the owner's own concurrent edit (owner-only route).
 */

const CHOOSE = 'Choose one of the listed options.';
const MAX_FREEZE_REASON = 300;
const HHMM = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

function revalidateRelease(): void {
  revalidatePath('/settings/release');
  revalidatePath('/environments');
  revalidatePath('/releases');
  revalidatePath('/approvals');
  revalidatePath('/');
}

async function readPolicy(values: Record<string, string>): Promise<{ ok: true; policy: ReleasePolicyDto } | { ok: false; state: ActionState }> {
  const current = await apiGet('/api/v1/organization/settings', organizationSettingsSchema);
  if (!current.ok) return { ok: false, state: releasePolicyErrorState(current.error, values, { approverRole: 'ADMIN' }) };
  return { ok: true, policy: current.data.releasePolicy };
}

async function savePolicy(policy: ReleasePolicyDto, values: Record<string, string>, message: string): Promise<ActionState> {
  const body = updateOrganizationSettingsBodySchema.safeParse({ releasePolicy: policy });
  if (!body.success) return formErrorState(CHOOSE, values);
  const result = await apiSend('PATCH', '/api/v1/organization/settings', body.data, organizationSettingsSchema);
  if (!result.ok) {
    const state = releasePolicyErrorState(result.error, values, { approverRole: policy.approverRole });
    if (state.status === 'error') {
      const fields: Record<string, string[]> = {};
      for (const [key, messages] of Object.entries(state.fieldErrors)) fields[key.replace(/^releasePolicy\.(freeze\.)?/, '')] = messages;
      state.fieldErrors = fields;
    }
    return state;
  }
  revalidateRelease();
  return { status: 'success', message };
}

/** Freeze production deploys (§14.3): the reason is required, at most 300 characters. */
export async function freezeAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const reason = formText(formData, 'reason').trim();
  if (!reason) return { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors: { reason: ['Required: say why, so members know when it ends.'] }, values };
  if (reason.length > MAX_FREEZE_REASON) return { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors: { reason: ['Must be at most 300 characters'] }, values };
  const read = await readPolicy(values);
  if (!read.ok) return read.state;
  const state = await savePolicy({ ...read.policy, freeze: { active: true, reason } }, values, 'Production deploys frozen.');
  return state.status === 'success' ? { ...state, announced: true } : state;
}

export async function liftFreezeAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const read = await readPolicy({});
  if (!read.ok) return read.state;
  const state = await savePolicy({ ...read.policy, freeze: { active: false, reason: null } }, {}, 'Freeze lifted. Waiting production deploys start now.');
  return state.status === 'success' ? { ...state, announced: true } : state;
}

/** The main policy form (§14.4): switches arrive as `on`/`off` hidden fields, choices from native radios and selects. */
export async function saveReleasePolicyAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const productionApproval = formText(formData, 'productionApproval');
  const approverRole = formText(formData, 'approverRole');
  const rounds = formText(formData, 'maxFixRounds');
  const fieldErrors: Record<string, string[]> = {};
  if (!(PRODUCTION_APPROVAL_MODES as readonly string[]).includes(productionApproval)) fieldErrors.productionApproval = [CHOOSE];
  if (!(APPROVER_ROLES as readonly string[]).includes(approverRole)) fieldErrors.approverRole = [CHOOSE];
  if (!/^[0-2]$/.test(rounds)) fieldErrors.maxFixRounds = [CHOOSE];
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors, values };
  const read = await readPolicy(values);
  if (!read.ok) return read.state;
  const next = releasePolicySchema.safeParse({
    ...read.policy,
    enabled: formText(formData, 'enabled') === 'on',
    productionApproval,
    approverRole,
    separationOfDuties: formText(formData, 'separationOfDuties') === 'on',
    securityReview: formText(formData, 'securityReview') === 'on',
    qaVerification: formText(formData, 'qaVerification') === 'on',
    maxFixRounds: Number(rounds),
  });
  if (!next.success) return formErrorState(CHOOSE, values);
  return savePolicy(next.data, values, 'Release policy saved.');
}

/**
 * Deploy windows (§14.5): `windowCount` rows named `windows.<i>.days` (repeated), `.start`, `.end`. Each row is checked
 * with the shared window schema's rules and gets its own field errors; no rows saves `[]` (any time).
 */
export async function saveWindowsAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const count = Number(formText(formData, 'windowCount'));
  if (!Number.isInteger(count) || count < 0 || count > 14) return formErrorState(BAD_SUBMISSION, values);
  const windows: ReleasePolicyDto['windows'] = [];
  const fieldErrors: Record<string, string[]> = {};
  for (let i = 0; i < count; i += 1) {
    const days = formData.getAll(`windows.${i}.days`).filter((day): day is string => typeof day === 'string');
    const start = formText(formData, `windows.${i}.start`);
    const end = formText(formData, `windows.${i}.end`);
    const ordered = WEEKDAYS.filter((day) => days.includes(day));
    if (ordered.length === 0) fieldErrors[`windows.${i}.days`] = ['Choose at least one day.'];
    if (!HHMM.test(start)) fieldErrors[`windows.${i}.start`] = ['Enter a time as HH:MM.'];
    if (!HHMM.test(end)) fieldErrors[`windows.${i}.end`] = ['Enter a time as HH:MM.'];
    else if (start === end) fieldErrors[`windows.${i}.end`] = ['End must differ from start. To allow any time, remove every window.'];
    const parsed = releaseWindowSchema.safeParse({ days: ordered, start, end });
    if (parsed.success) windows.push(parsed.data);
  }
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors, values };
  const read = await readPolicy(values);
  if (!read.ok) return read.state;
  return savePolicy({ ...read.policy, windows }, values, 'Deploy windows saved.');
}

/** Scheduling (§15): two native selects; an empty organization cap is null: the worker's default cap (half its slots, rounded up). */
export async function saveSchedulingAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const perProject = formText(formData, 'maxConcurrentRunsPerProject');
  const organization = formText(formData, 'maxConcurrentRuns');
  const parsed = updateOrganizationSettingsBodySchema.safeParse({
    maxConcurrentRunsPerProject: /^\d+$/.test(perProject) ? Number(perProject) : perProject,
    maxConcurrentRuns: organization === '' ? null : /^\d+$/.test(organization) ? Number(organization) : organization,
  });
  if (!parsed.success) return formErrorState(CHOOSE, values);
  const result = await apiSend('PATCH', '/api/v1/organization/settings', parsed.data, organizationSettingsSchema);
  if (!result.ok) return result.error.code === 'VALIDATION_FAILED' ? formErrorState(CHOOSE, values) : schedulingErrorState(result.error, values);
  revalidatePath('/settings/scheduling');
  return { status: 'success', message: 'Scheduling saved.' };
}

