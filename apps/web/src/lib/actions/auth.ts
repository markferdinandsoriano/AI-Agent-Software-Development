'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { loginBodySchema, meResponseSchema, signupBodySchema, switchOrganizationBodySchema } from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import { safeNextPath } from '../paths';
import { clearSessionCookie, setSessionCookie } from '../session-cookie';
import { type ActionState, apiErrorState, formText, formValues, zodErrorState } from './state';

const NO_SESSION = 'The server did not start a session. Try again.';

export async function loginAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const parsed = loginBodySchema.safeParse({ email: formText(formData, 'email'), password: formText(formData, 'password') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/auth/login', parsed.data, meResponseSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  if (!result.sessionToken) return { status: 'error', message: NO_SESSION, fieldErrors: {}, values };
  await setSessionCookie(result.sessionToken);
  redirect(safeNextPath(formText(formData, 'next')));
}

export async function signupAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  const values = formValues(formData);
  const parsed = signupBodySchema.safeParse({
    name: formText(formData, 'name'),
    email: formText(formData, 'email'),
    password: formText(formData, 'password'),
    organizationName: formText(formData, 'organizationName'),
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/auth/signup', parsed.data, meResponseSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  if (!result.sessionToken) return { status: 'error', message: NO_SESSION, fieldErrors: {}, values };
  await setSessionCookie(result.sessionToken);
  redirect('/');
}

export async function logoutAction(formData: FormData): Promise<void> {
  // Clear the local cookie even if the API is unreachable; the server session expires on its own.
  await apiSendNoContent('POST', '/api/v1/auth/logout');
  await clearSessionCookie();
  const next = safeNextPath(formText(formData, 'next'));
  redirect(next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`);
}

export async function switchOrganizationAction(formData: FormData): Promise<void> {
  const parsed = switchOrganizationBodySchema.safeParse({ organizationId: formText(formData, 'organizationId') });
  if (!parsed.success) return;
  const result = await apiSend('POST', '/api/v1/auth/switch-organization', parsed.data, meResponseSchema);
  if (result.ok) revalidatePath('/', 'layout');
  redirect('/');
}
