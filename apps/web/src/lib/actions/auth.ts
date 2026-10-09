'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { loginBodySchema, meResponseSchema, signupBodySchema, switchOrganizationBodySchema } from '@aico/shared';
import { type ApiResult } from '../api/request';
import { apiSend, apiSendNoContent } from '../api/client';
import { safeNextPath } from '../paths';
import { clearSessionCookie, setSessionCookie } from '../session-cookie';
import { type ActionState, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

const NO_SESSION = 'The server did not start a session. Try again.';
const BAD_SUBMISSION = 'That submission could not be read. Reload the page and try again.';

/** Returns an error state, or undefined after the cookie is set (caller then redirects). */
async function startSession(result: ApiResult<unknown>, values: Record<string, string>): Promise<ActionState | undefined> {
  if (!result.ok) return apiErrorState(result.error, values);
  if (!result.sessionToken) return formErrorState(NO_SESSION, values);
  await setSessionCookie(result.sessionToken);
  return undefined;
}

export async function loginAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const parsed = loginBodySchema.safeParse({ email: formText(formData, 'email'), password: formText(formData, 'password') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const failure = await startSession(await apiSend('POST', '/api/v1/auth/login', parsed.data, meResponseSchema), values);
  if (failure) return failure;
  redirect(safeNextPath(formText(formData, 'next')));
}

export async function signupAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const parsed = signupBodySchema.safeParse({
    name: formText(formData, 'name'),
    email: formText(formData, 'email'),
    password: formText(formData, 'password'),
    organizationName: formText(formData, 'organizationName'),
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const failure = await startSession(await apiSend('POST', '/api/v1/auth/signup', parsed.data, meResponseSchema), values);
  if (failure) return failure;
  redirect('/');
}

export async function logoutAction(formData: FormData): Promise<void> {
  if (!(formData instanceof FormData)) throw new Error(BAD_SUBMISSION);
  // Clear the local cookie even if the API is unreachable or errors; the server session expires on its own.
  await apiSendNoContent('POST', '/api/v1/auth/logout');
  await clearSessionCookie();
  const next = safeNextPath(formText(formData, 'next'));
  redirect(next === '/' ? '/login' : `/login?next=${encodeURIComponent(next)}`);
}

export async function switchOrganizationAction(formData: FormData): Promise<void> {
  if (!(formData instanceof FormData)) throw new Error(BAD_SUBMISSION);
  const parsed = switchOrganizationBodySchema.safeParse({ organizationId: formText(formData, 'organizationId') });
  if (!parsed.success) return;
  const result = await apiSend('POST', '/api/v1/auth/switch-organization', parsed.data, meResponseSchema);
  if (result.ok) revalidatePath('/', 'layout');
  redirect('/');
}
