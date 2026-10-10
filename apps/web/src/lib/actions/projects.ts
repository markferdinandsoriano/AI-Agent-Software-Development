'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { createProjectBodySchema, MAX_ACTIVE_PROJECTS_PER_ORGANIZATION, projectDetailSchema } from '@aico/shared';
import { apiSend } from '../api/client';
import type { ApiError } from '../api/request';
import { noticeQuery } from '../notices';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

function activeLimit(details: unknown): number {
  if (typeof details === 'object' && details !== null && 'limit' in details && typeof details.limit === 'number') return details.limit;
  return MAX_ACTIVE_PROJECTS_PER_ORGANIZATION;
}

/** Form-level wording for the errors a create can hit; the entered name and brief are always kept. */
function createErrorState(error: ApiError, values: Record<string, string>): ActionState {
  switch (error.code) {
    case 'NO_CEO_AGENT':
      return {
        status: 'error',
        message: 'No CEO agent can take this brief. Register a CEO agent, or re-enable one that is disabled or suspended, then submit again.',
        fieldErrors: {},
        values,
        link: { href: '/organization/agents/new', label: 'Register agent' },
      };
    case 'TOO_MANY_ACTIVE_PROJECTS':
      return formErrorState(
        `You already have ${activeLimit(error.details)} open projects (in progress, paused or cancelling). Finish or cancel one before starting another.`,
        values,
      );
    case 'FORBIDDEN':
      return formErrorState('Only owners and admins can create projects. Your role may have changed; reload the page.', values);
    case 'API_UNREACHABLE':
      return formErrorState('Can’t reach the API. Your brief is still here; try again.', values);
    default:
      return apiErrorState(error, values);
  }
}

export async function createProjectAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const parsed = createProjectBodySchema.safeParse({ name: formText(formData, 'name'), brief: formText(formData, 'brief') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/projects', parsed.data, projectDetailSchema);
  if (!result.ok) return createErrorState(result.error, values);
  revalidatePath('/projects');
  redirect(`/projects/${result.data.id}${noticeQuery('project-created')}`);
}
