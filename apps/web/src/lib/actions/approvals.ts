'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { approvalSchema, approveApprovalBodySchema, rejectApprovalBodySchema } from '@aico/shared';
import { apiSend } from '../api/client';
import type { ApiError } from '../api/request';
import { productionDecisionErrorState } from '../releases/errors';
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

// Production releases (Phase 6 ux §10.4) ------------------------------------------------------------------------

function productionIds(formData: FormData) {
  const parse = (name: string) => {
    const parsed = z.uuid().safeParse(formText(formData, name));
    return parsed.success ? parsed.data : null;
  };
  return {
    approvalId: parse('approvalId'),
    projectId: parse('projectId'),
    releaseId: parse('releaseId'),
    environmentId: parse('environmentId'),
    approverRole: formText(formData, 'approverRole') === 'OWNER' ? ('OWNER' as const) : ('ADMIN' as const),
  };
}

function revalidateProduction(ids: ReturnType<typeof productionIds>): void {
  revalidatePath('/approvals');
  revalidatePath('/releases');
  revalidatePath('/environments');
  revalidatePath('/tasks');
  revalidatePath('/projects');
  revalidatePath('/defects', 'layout');
  revalidatePath('/');
  if (ids.releaseId) revalidatePath(`/releases/${ids.releaseId}`);
  if (ids.environmentId) revalidatePath(`/environments/${ids.environmentId}`);
  if (ids.projectId) revalidatePath(`/projects/${ids.projectId}`);
}

/** Approve and deploy: a reason is required when blocking defects are accepted (`accepts=1`), optional otherwise (V-19). */
export async function approveProductionAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const ids = productionIds(formData);
  if (!ids.approvalId) return formErrorState(BAD_SUBMISSION, values);
  const accepts = formText(formData, 'accepts') === '1';
  const reason = formText(formData, 'reason');
  if (accepts && reason.trim() === '') {
    return { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors: { reason: ['Required: you’re accepting blocking defects.'] }, values };
  }
  const parsed = approveApprovalBodySchema.safeParse(reason.trim() ? { reason } : undefined);
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', `/api/v1/approvals/${ids.approvalId}/approve`, parsed.data ?? undefined, approvalSchema);
  if (!result.ok) {
    if (result.error.status === 409 || result.error.status === 404) revalidateProduction(ids);
    return productionDecisionErrorState(result.error, values, { approverRole: ids.approverRole, accepts });
  }
  revalidateProduction(ids);
  return SUCCESS;
}

export async function rejectProductionAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const ids = productionIds(formData);
  if (!ids.approvalId) return formErrorState(BAD_SUBMISSION, values);
  const parsed = rejectApprovalBodySchema.safeParse({ reason: formText(formData, 'reason') });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('POST', `/api/v1/approvals/${ids.approvalId}/reject`, parsed.data, approvalSchema);
  if (!result.ok) {
    if (result.error.status === 409 || result.error.status === 404) revalidateProduction(ids);
    return productionDecisionErrorState(result.error, values, { approverRole: ids.approverRole, accepts: false });
  }
  revalidateProduction(ids);
  return SUCCESS;
}
