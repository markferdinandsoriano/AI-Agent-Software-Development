'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { defectDetailSchema, resolveDefectBodySchema } from '@aico/shared';
import { apiSend } from '../api/client';
import type { ApiError } from '../api/request';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

const CHOOSE = 'Choose accept the risk or won’t fix.';

function revalidateDefect(projectId: string | null, pullRequestId: string | null): void {
  revalidatePath('/defects', 'layout');
  if (pullRequestId) revalidatePath(`/pull-requests/${pullRequestId}`);
  if (projectId) revalidatePath(`/projects/${projectId}`);
}

function detail(details: unknown, key: string): unknown {
  return typeof details === 'object' && details !== null && key in details ? (details as Record<string, unknown>)[key] : undefined;
}

function resolutionErrorState(error: ApiError, values: Record<string, string>): ActionState {
  switch (error.code) {
    case 'DEFECT_DECIDED_BY_APPROVAL':
      return formErrorState('This defect is blocking, so it can only be decided with the quality gate. The page has been refreshed.', values);
    case 'CONFLICT':
      if (detail(error.details, 'reason') === 'defect_already_resolved') {
        return formErrorState('This defect was already resolved by someone else or by a review. The page has been refreshed.', values);
      }
      return apiErrorState(error, values);
    case 'FORBIDDEN':
      return formErrorState('Only owners and admins can resolve defects. Your role may have changed; reload the page.', values);
    case 'API_UNREACHABLE':
      return formErrorState('Can’t reach the API. Nothing was saved; your reason is still here.', values);
    case 'NOT_FOUND':
      return formErrorState('This defect no longer exists, or it belongs to another organization.', values);
    default:
      return apiErrorState(error, values);
  }
}

/**
 * POST /defects/:id/resolution (ADMIN): an open non-blocking defect is accepted or marked won't fix with a reason
 * (REQ-59). A repeated identical decision is a success; the API stays the authority on which defects qualify.
 */
export async function resolveDefectAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const defectId = z.uuid().safeParse(formText(formData, 'defectId'));
  const projectId = z.uuid().safeParse(formText(formData, 'projectId'));
  const pullRequestId = z.uuid().safeParse(formText(formData, 'pullRequestId'));
  if (!defectId.success) return formErrorState(BAD_SUBMISSION, values);
  const parsed = resolveDefectBodySchema.safeParse({ status: formText(formData, 'status'), reason: formText(formData, 'reason') });
  if (!parsed.success) {
    const state = zodErrorState(parsed.error, values);
    if (state.status === 'error' && state.fieldErrors.status) state.fieldErrors.status = [CHOOSE];
    return state;
  }
  const ids = [projectId.success ? projectId.data : null, pullRequestId.success ? pullRequestId.data : null] as const;
  const result = await apiSend('POST', `/api/v1/defects/${defectId.data}/resolution`, parsed.data, defectDetailSchema);
  if (!result.ok) {
    if (result.error.status === 409 || result.error.status === 404) revalidateDefect(...ids);
    const state = resolutionErrorState(result.error, values);
    if (state.status === 'error' && state.fieldErrors.status) state.fieldErrors.status = [CHOOSE];
    return state;
  }
  revalidateDefect(...ids);
  return { status: 'success', message: '', announced: true };
}
