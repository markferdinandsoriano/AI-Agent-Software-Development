'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { createReleaseResponseSchema, DEPLOYMENT_ACTIONS, deploymentSchema, ENVIRONMENT_NAMES, requestDeploymentBodySchema } from '@aico/shared';
import { apiSend } from '../api/client';
import { deploymentActionWord, deploymentStatusWord } from '../environments/format';
import { cancelDeploymentErrorState, createReleaseErrorState, deploymentErrorState } from '../releases/errors';
import { type ActionState, BAD_SUBMISSION, formErrorState, formText, formValues, zodErrorState } from './state';

const uuid = (value: string) => {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
};

/** Every page a deployment or release changes (Phase 6 brief: releases, environments, approvals, projects, overview). */
function revalidateDelivery(ids: { environmentId?: string | null; releaseId?: string | null; projectId?: string | null }): void {
  revalidatePath('/environments');
  revalidatePath('/releases');
  revalidatePath('/approvals');
  revalidatePath('/tasks');
  revalidatePath('/projects');
  revalidatePath('/');
  if (ids.environmentId) revalidatePath(`/environments/${ids.environmentId}`);
  if (ids.releaseId) revalidatePath(`/releases/${ids.releaseId}`);
  if (ids.projectId) revalidatePath(`/projects/${ids.projectId}`);
}

/** "waiting for the next window" / "waiting: deploys frozen" (§9.5.5). */
function outcomeWords(status: string, notBefore: string | null): string {
  if (status === 'waiting') return notBefore ? 'waiting for the next window' : 'waiting: deploys frozen';
  return deploymentStatusWord(status);
}

/**
 * Deploy, roll back, stop or start (Phase 6 ux §9.5): POST /environments/:id/deployments, or by project and name for a
 * project's first deploy (§5.10, A-41). The production reason is checked here first; the API stays the authority.
 * Hidden fields `tag`, `environment` and `approverRole` only choose the error copy.
 */
export async function requestDeploymentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const environmentId = uuid(formText(formData, 'environmentId'));
  const projectId = uuid(formText(formData, 'projectId'));
  const environmentName = formText(formData, 'environmentName');
  const environment = formText(formData, 'environment') === 'production' || environmentName === 'production' ? 'production' : 'staging';
  const action = formText(formData, 'action');
  const releaseId = formText(formData, 'releaseId');
  const reason = formText(formData, 'reason').trim();
  if (!(DEPLOYMENT_ACTIONS as readonly string[]).includes(action)) return formErrorState(BAD_SUBMISSION, values);
  if (!environmentId && !(projectId && (ENVIRONMENT_NAMES as readonly string[]).includes(environmentName))) return formErrorState(BAD_SUBMISSION, values);
  const fieldErrors: Record<string, string[]> = {};
  if (action === 'deploy' && !releaseId) fieldErrors.releaseId = ['Choose a release.'];
  if (action === 'deploy' && environment === 'production' && !reason) fieldErrors.reason = ['Required for production deploys.'];
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors, values };
  const parsed = requestDeploymentBodySchema.safeParse({
    action,
    ...(action === 'deploy' ? { releaseId } : {}),
    ...(reason ? { reason } : {}),
  });
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const path = environmentId ? `/api/v1/environments/${environmentId}/deployments` : `/api/v1/projects/${projectId}/environments/${environmentName}/deployments`;
  const result = await apiSend('POST', path, parsed.data, deploymentSchema);
  const approverRole = formText(formData, 'approverRole') === 'OWNER' ? 'OWNER' : 'ADMIN';
  if (!result.ok) {
    if (result.error.status === 409 || result.error.status === 404) revalidateDelivery({ environmentId, releaseId: uuid(releaseId), projectId });
    return deploymentErrorState(result.error, values, { tag: formText(formData, 'tag') || null, approverRole, environment });
  }
  const deployment = result.data;
  revalidateDelivery({ environmentId: deployment.environmentId, releaseId: uuid(releaseId), projectId: projectId ?? deployment.projectId });
  return {
    status: 'success',
    message: `${deploymentActionWord(deployment.action)} requested: ${outcomeWords(deployment.status, deployment.notBefore)}.`,
    data: { status: deployment.status, environmentId: deployment.environmentId, action: deployment.action, deploymentId: deployment.id },
    announced: true,
  };
}

/** Cancel a request that hasn't touched the environment (§9.5.6): no dialog, repeat is a no-op. */
export async function cancelDeploymentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const deploymentId = uuid(formText(formData, 'deploymentId'));
  if (!deploymentId) return formErrorState(BAD_SUBMISSION, {});
  const ids = { environmentId: uuid(formText(formData, 'environmentId')), projectId: uuid(formText(formData, 'projectId')), releaseId: uuid(formText(formData, 'releaseId')) };
  const result = await apiSend('POST', `/api/v1/deployments/${deploymentId}/cancel`, undefined, deploymentSchema);
  revalidateDelivery(ids);
  if (!result.ok) return cancelDeploymentErrorState(result.error);
  return { status: 'success', message: 'Request cancelled.', announced: true };
}

/** "Create release" on the project page (§11.3): POST /projects/:id/releases → 201 with the new task. */
export async function createReleaseAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const projectId = uuid(formText(formData, 'projectId'));
  if (!projectId) return formErrorState(BAD_SUBMISSION, {});
  const result = await apiSend('POST', `/api/v1/projects/${projectId}/releases`, undefined, createReleaseResponseSchema);
  revalidateDelivery({ projectId });
  if (!result.ok) return createReleaseErrorState(result.error, { owner: formText(formData, 'owner') === '1' });
  return { status: 'success', message: '', data: { taskId: result.data.taskId }, announced: true };
}
