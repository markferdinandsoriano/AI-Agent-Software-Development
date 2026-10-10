'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { approvalSchema, rejectApprovalBodySchema } from '@aico/shared';
import { apiSend } from '../api/client';
import type { ApiError } from '../api/request';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

type Kind = 'project_plan' | 'technical_plan' | 'quality_gate';
const SUBJECT: Record<Kind, string> = { project_plan: 'plan', technical_plan: 'technical plan', quality_gate: 'quality gate' };

function decisionErrorState(error: ApiError, values: Record<string, string>, kind: Kind): ActionState {
  const subject = SUBJECT[kind];
  switch (error.code) {
    case 'APPROVAL_ALREADY_DECIDED':
      return formErrorState(`This ${subject} was already decided, or its project was cancelled. The page has been refreshed.`, values);
    case 'FORBIDDEN':
      return formErrorState(`Only owners and admins can decide ${subject}s. Your role may have changed; reload the page.`, values);
    case 'API_UNREACHABLE':
      return formErrorState(kind === 'quality_gate' ? 'Can’t reach the API. Nothing was decided; your reason is still here.' : 'Can’t reach the API. Nothing was decided; try again.', values);
    case 'NOT_FOUND':
      return formErrorState('This approval no longer exists. The page has been refreshed.', values);
    case 'VALIDATION_FAILED': {
      const state = apiErrorState(error, values);
      // A quality gate needs a reason (REQ-62): the API's 400 lands on the Reason field.
      if (kind === 'quality_gate' && state.status === 'error' && !state.fieldErrors.reason) state.fieldErrors.reason = ['Required'];
      return state;
    }
    default:
      return apiErrorState(error, values);
  }
}

function revalidateDecision(projectId: string | null, pullRequestId: string | null): void {
  revalidatePath('/approvals');
  revalidatePath('/tasks');
  revalidatePath('/projects');
  revalidatePath('/repositories');
  revalidatePath('/defects', 'layout');
  if (projectId) revalidatePath(`/projects/${projectId}`);
  if (pullRequestId) revalidatePath(`/pull-requests/${pullRequestId}`);
}

function ids(formData: FormData) {
  const approvalId = z.uuid().safeParse(formText(formData, 'approvalId'));
  const projectId = z.uuid().safeParse(formText(formData, 'projectId'));
  const pullRequestId = z.uuid().safeParse(formText(formData, 'pullRequestId'));
  const raw = formText(formData, 'kind');
  return {
    approvalId: approvalId.success ? approvalId.data : null,
    projectId: projectId.success ? projectId.data : null,
    pullRequestId: pullRequestId.success ? pullRequestId.data : null,
    // Picks the wording and whether a reason is collected; the API decides by the approval's own kind.
    kind: (raw === 'technical_plan' || raw === 'quality_gate' ? raw : 'project_plan') as Kind,
  };
}

const SUCCESS: ActionState = { status: 'success', message: '', announced: true };

/** Approve a plan (no body), or accept a quality gate (a reason is required, REQ-62). */
export async function approvePlanAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const { approvalId, projectId, pullRequestId, kind } = ids(formData);
  if (!approvalId) return formErrorState(BAD_SUBMISSION, values);
  let body: { reason: string } | undefined;
  if (kind === 'quality_gate') {
    const parsed = rejectApprovalBodySchema.safeParse({ reason: formText(formData, 'reason') });
    if (!parsed.success) return zodErrorState(parsed.error, values);
    body = parsed.data;
  }
  const result = await apiSend('POST', `/api/v1/approvals/${approvalId}/approve`, body, approvalSchema);
  if (!result.ok) {
    if (result.error.status === 409 || result.error.status === 404) revalidateDecision(projectId, pullRequestId);
    return decisionErrorState(result.error, kind === 'quality_gate' ? values : {}, kind);
  }
  revalidateDecision(projectId, pullRequestId);
  return SUCCESS;
}

export async function rejectPlanAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const { approvalId, projectId, pullRequestId, kind } = ids(formData);
  if (!approvalId) return formErrorState(BAD_SUBMISSION, values);
  const parsed = rejectApprovalBodySchema.safeParse({ reason: formText(formData, 'reason') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', `/api/v1/approvals/${approvalId}/reject`, parsed.data, approvalSchema);
  if (!result.ok) {
    if (result.error.status === 409 || result.error.status === 404) revalidateDecision(projectId, pullRequestId);
    return decisionErrorState(result.error, values, kind);
  }
  revalidateDecision(projectId, pullRequestId);
  return SUCCESS;
}
