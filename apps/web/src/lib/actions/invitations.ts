'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  acceptInvitationBodySchema,
  acceptInvitationResponseSchema,
  createInvitationBodySchema,
  createInvitationResponseSchema,
  invitationListResponseSchema,
} from '@aico/shared';
import { apiGet, apiSend, apiSendNoContent } from '../api/client';
import { noticeQuery } from '../notices';
import { setSessionCookie } from '../session-cookie';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

export async function createInvitationAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const parsed = createInvitationBodySchema.safeParse({ email: formText(formData, 'email'), role: formText(formData, 'role') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  // The API revokes any pending invitation for the same email when it creates a new one but does not say so in its
  // response, so look first and tell the user. Best effort: if the lookup fails the creation still proceeds.
  const existing = await apiGet('/api/v1/invitations', invitationListResponseSchema);
  const replacing = existing.ok && existing.data.items.some((i) => i.status === 'PENDING' && i.email === parsed.data.email);
  const result = await apiSend('POST', '/api/v1/invitations', parsed.data, createInvitationResponseSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/settings/invitations');
  revalidatePath('/settings/audit-log');
  return {
    status: 'success',
    message: `Invitation created for ${result.data.invitation.email}.${replacing ? ' The earlier pending invitation for this email was revoked and its link no longer works.' : ''}`,
    data: { acceptPath: result.data.acceptPath, email: result.data.invitation.email, ...(replacing ? { replaced: 'true' } : {}) },
  };
}

export async function revokeInvitationAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const id = z.uuid().safeParse(formText(formData, 'invitationId'));
  if (!id.success) return formErrorState('Invalid invitation.', {});
  const result = await apiSendNoContent('DELETE', `/api/v1/invitations/${id.data}`);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath('/settings/invitations');
  revalidatePath('/settings/audit-log');
  return { status: 'success', message: 'Invitation revoked.' };
}

export async function acceptInvitationAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  // The token is never echoed back in state: `values` would otherwise carry it into the page payload.
  delete values.token;
  const name = formText(formData, 'name');
  const password = formText(formData, 'password');
  const parsed = acceptInvitationBodySchema.safeParse({
    token: formText(formData, 'token'),
    ...(name ? { name } : {}),
    ...(password ? { password } : {}),
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/invitations/accept', parsed.data, acceptInvitationResponseSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  if (result.sessionToken) await setSessionCookie(result.sessionToken);
  revalidatePath('/', 'layout');
  redirect(`/${noticeQuery('invitation-accepted')}`);
}
