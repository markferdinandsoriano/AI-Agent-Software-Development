'use server';

import { revalidatePath } from 'next/cache';
import { organizationSettingsSchema, updateOrganizationSettingsBodySchema } from '@aico/shared';
import { apiSend } from '../api/client';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

const AMOUNT_MESSAGE = 'Enter an amount in dollars with up to 2 decimal places, for example 25 or 25.50.';

/** PATCH /organization/settings (OWNER). Always sends both fields (U-7); an empty limit removes it. */
export async function updateLimitsAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const amount = formText(formData, 'dailyCostLimitUsd').trim();
  const parsed = updateOrganizationSettingsBodySchema.safeParse({
    dailyCostLimitUsd: amount === '' ? null : amount,
    requirePlanApproval: formData.get('requirePlanApproval') === 'on',
  });
  if (!parsed.success) {
    const state = zodErrorState(parsed.error, values);
    if (state.status === 'error' && state.fieldErrors.dailyCostLimitUsd) state.fieldErrors.dailyCostLimitUsd = [AMOUNT_MESSAGE];
    return state;
  }
  const result = await apiSend('PATCH', '/api/v1/organization/settings', parsed.data, organizationSettingsSchema);
  if (!result.ok) {
    if (result.error.code === 'FORBIDDEN') return formErrorState('Only the owner can change limits. Your role may have changed; reload the page.', values);
    if (result.error.code === 'API_UNREACHABLE') return formErrorState('Can’t reach the API. Your changes are still here; try again.', values);
    const state = apiErrorState(result.error, values);
    if (state.status === 'error' && state.fieldErrors.dailyCostLimitUsd) state.fieldErrors.dailyCostLimitUsd = [AMOUNT_MESSAGE];
    return state;
  }
  revalidatePath('/budget');
  revalidatePath('/approvals');
  revalidatePath('/');
  return { status: 'success', message: 'Limits saved.' };
}

const CHOOSE = 'Choose one of the listed options.';

/**
 * PATCH /organization/settings with the whole `qualityPolicy` (OWNER, A-23): the four switches, the block severity and
 * the fix rounds. Native selects make wrong values impossible except by tampering, which gets one plain message.
 */
export async function updateQualityPolicyAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const rounds = formText(formData, 'maxRemediationRounds');
  const parsed = updateOrganizationSettingsBodySchema.safeParse({
    qualityPolicy: {
      v: 1,
      lint: formText(formData, 'lint') === 'on',
      audit: formText(formData, 'audit') === 'on',
      securityReview: formText(formData, 'securityReview') === 'on',
      qaReview: formText(formData, 'qaReview') === 'on',
      blockSeverity: formText(formData, 'blockSeverity'),
      maxRemediationRounds: /^\d$/.test(rounds) ? Number(rounds) : rounds,
    },
  });
  if (!parsed.success) {
    const state = zodErrorState(parsed.error, values);
    if (state.status === 'error') {
      const fields: Record<string, string[]> = {};
      for (const key of Object.keys(state.fieldErrors)) fields[key.replace(/^qualityPolicy\./, '')] = [CHOOSE];
      state.fieldErrors = fields;
    }
    return state;
  }
  const result = await apiSend('PATCH', '/api/v1/organization/settings', parsed.data, organizationSettingsSchema);
  if (!result.ok) {
    if (result.error.code === 'FORBIDDEN') return formErrorState('Only the owner can change the quality policy. Your role may have changed; reload the page.', values);
    if (result.error.code === 'API_UNREACHABLE') return formErrorState('Can’t reach the API. Your changes are still here; try again.', values);
    const state = apiErrorState(result.error, values);
    if (state.status === 'error') {
      const fields: Record<string, string[]> = {};
      for (const [key, messages] of Object.entries(state.fieldErrors)) fields[key.replace(/^qualityPolicy\./, '')] = messages;
      state.fieldErrors = fields;
    }
    return state;
  }
  revalidatePath('/settings/quality');
  revalidatePath('/approvals');
  return { status: 'success', message: 'Quality policy saved.' };
}
