'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { approvalSchema, rejectApprovalBodySchema } from '@aico/shared';
import { apiSend } from '../api/client';
import type { ApiError } from '../api/request';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

function decisionErrorState(error: ApiError, values: Record<string, string>, technical: boolean): ActionState {
  const plan = technical ? 'technical plan' : 'plan';
  switch (error.code) {
    case 'APPROVAL_ALREADY_DECIDED':
      return formErrorState(`This ${plan} was already decided, or its project was cancelled. The page has been refreshed.`, values);
    case 'FORBIDDEN':
      return formErrorState(`Only owners and admins can decide ${plan}s. Your role may have changed; reload the page.`, values);
    case 'API_UNREACHABLE':
      return formErrorState('Can’t reach the API. Nothing was decided; try again.', values);
    case 'NOT_FOUND':
      return formErrorState('This approval no longer exists. The page has been refreshed.', values);
    default:
      return apiErrorState(error, values);
  }
}

function revalidateDecision(projectId: string | null): void {
  revalidatePath('/approvals');
  revalidatePath('/tasks');
  revalidatePath('/projects');
  revalidatePath('/repositories');
  if (projectId) revalidatePath(`/projects/${projectId}`);
}

function ids(formData: FormData) {
  const approvalId = z.uuid().safeParse(formText(formData, 'approvalId'));
  const projectId = z.uuid().safeParse(formText(formData, 'projectId'));
  return {
    approvalId: approvalId.success ? approvalId.data : null,
    projectId: projectId.success ? projectId.data : null,
    // Only picks the error wording; the API decides by the approval's own kind.
    technical: formText(formData, 'kind') === 'technical_plan',
  };
}

const SUCCESS: ActionState = { status: 'success', message: '', announced: true };

export async function approvePlanAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const { approvalId, projectId, technical } = ids(formData);
  if (!approvalId) return formErrorState(BAD_SUBMISSION, {});
  const result = await apiSend('POST', `/api/v1/approvals/${approvalId}/approve`, undefined, approvalSchema);
  if (!result.ok) {
    if (result.error.status === 409 || result.error.status === 404) revalidateDecision(projectId);
    return decisionErrorState(result.error, {}, technical);
  }
  revalidateDecision(projectId);
  return SUCCESS;
}

export async function rejectPlanAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const { approvalId, projectId, technical } = ids(formData);
  if (!approvalId) return formErrorState(BAD_SUBMISSION, values);
  const parsed = rejectApprovalBodySchema.safeParse({ reason: formText(formData, 'reason') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', `/api/v1/approvals/${approvalId}/reject`, parsed.data, approvalSchema);
  if (!result.ok) {
    if (result.error.status === 409 || result.error.status === 404) revalidateDecision(projectId);
    return decisionErrorState(result.error, values, technical);
  }
  revalidateDecision(projectId);
  return SUCCESS;
}
