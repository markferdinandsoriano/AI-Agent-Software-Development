'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { memberSchema, updateMemberBodySchema } from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

const membershipId = z.uuid();

export async function changeMemberRoleAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const id = membershipId.safeParse(formText(formData, 'membershipId'));
  if (!id.success) return formErrorState('Invalid member.', values);
  const parsed = updateMemberBodySchema.safeParse({ role: formText(formData, 'role') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('PATCH', `/api/v1/members/${id.data}`, parsed.data, memberSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/settings/members');
  revalidatePath('/settings/audit-log');
  return { status: 'success', message: 'Role updated.' };
}

export async function removeMemberAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const id = membershipId.safeParse(formText(formData, 'membershipId'));
  if (!id.success) return formErrorState('Invalid member.', {});
  const result = await apiSendNoContent('DELETE', `/api/v1/members/${id.data}`);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath('/settings/members');
  revalidatePath('/settings/audit-log');
  return { status: 'success', message: 'Member removed.' };
}
