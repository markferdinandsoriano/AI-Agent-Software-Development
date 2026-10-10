'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  agentConfigInputSchema,
  agentConfigVersionSchema,
  agentSchema,
  createAgentBodySchema,
  diffAgentConfig,
  updateAgentBodySchema,
} from '@aico/shared';
import { apiGet, apiSend, apiSendNoContent } from '../api/client';
import { agentConfigErrorState, agentConfigFromForm } from '../forms/agent-config';
import { noticeQuery } from '../notices';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText, formValues, zodErrorState } from './state';

const agentIdSchema = z.uuid();

export async function createAgentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const parsed = createAgentBodySchema.safeParse({
    name: formText(formData, 'name'),
    role: formText(formData, 'role'),
    departmentId: formText(formData, 'departmentId'),
    enabled: formData.get('enabled') === 'on',
    config: agentConfigFromForm(formData),
  });
  if (!parsed.success) return agentConfigErrorState(parsed.error, values);
  const result = await apiSend('POST', '/api/v1/agents', parsed.data, agentSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/organization');
  redirect(`/organization/agents/${result.data.id}${noticeQuery('agent-created')}`);
}

export async function updateAgentDetailsAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const id = agentIdSchema.safeParse(formText(formData, 'agentId'));
  if (!id.success) return formErrorState('Invalid agent.', values);
  // Send only what this form changed, so a stale form cannot undo a concurrent enable/disable or move.
  const submitted = {
    name: formText(formData, 'name'),
    departmentId: formText(formData, 'departmentId'),
    enabled: formData.get('enabled') === 'on',
  };
  const changes: { name?: string; departmentId?: string; enabled?: boolean } = {};
  if (submitted.name !== formText(formData, 'originalName')) changes.name = submitted.name;
  if (submitted.departmentId !== formText(formData, 'originalDepartmentId')) changes.departmentId = submitted.departmentId;
  if (submitted.enabled !== (formText(formData, 'originalEnabled') === 'true')) changes.enabled = submitted.enabled;
  if (Object.keys(changes).length === 0) return formErrorState('No changes to save.', values);
  const parsed = updateAgentBodySchema.safeParse(changes);
  if (!parsed.success) return zodErrorState(parsed.error, values);
  const result = await apiSend('PATCH', `/api/v1/agents/${id.data}`, parsed.data, agentSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath('/organization');
  revalidatePath(`/organization/agents/${id.data}`);
  revalidatePath(`/organization/agents/${id.data}/edit`);
  return { status: 'success', message: 'Agent details saved.' };
}

export async function createConfigVersionAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const id = agentIdSchema.safeParse(formText(formData, 'agentId'));
  if (!id.success) return formErrorState('Invalid agent.', values);
  const parsed = agentConfigInputSchema.safeParse(agentConfigFromForm(formData));
  if (!parsed.success) return agentConfigErrorState(parsed.error, values);

  const current = await apiGet(`/api/v1/agents/${id.data}`, agentSchema);
  if (!current.ok) return apiErrorState(current.error, values);
  if (diffAgentConfig(current.data.currentConfig, parsed.data).length === 0) {
    return formErrorState(`No changes to save. The configuration matches version ${current.data.currentConfig.version}.`, values);
  }
  const result = await apiSend('POST', `/api/v1/agents/${id.data}/config-versions`, parsed.data, agentConfigVersionSchema);
  if (!result.ok) return apiErrorState(result.error, values);
  revalidatePath(`/organization/agents/${id.data}`);
  revalidatePath('/organization');
  redirect(`/organization/agents/${id.data}${noticeQuery('version-created')}`);
}

export async function toggleAgentEnabledAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const id = agentIdSchema.safeParse(formText(formData, 'agentId'));
  if (!id.success) return formErrorState('Invalid agent.', {});
  const enabled = formText(formData, 'enabled') === 'true';
  // Re-enabling clears a budget suspension (the API does it); the flag only picks the confirmation wording.
  const wasSuspended = formText(formData, 'suspended') === 'true';
  const result = await apiSend('PATCH', `/api/v1/agents/${id.data}`, { enabled }, agentSchema);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath(`/organization/agents/${id.data}`);
  revalidatePath(`/organization/agents/${id.data}/edit`);
  revalidatePath('/organization');
  const message = !enabled ? 'Agent disabled.' : wasSuspended ? 'Agent re-enabled. Suspension cleared.' : 'Agent enabled.';
  return { status: 'success', message };
}

/** DELETE /agents/:id archives (Phase 2A): history and config versions are kept. */
export async function archiveAgentAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const id = agentIdSchema.safeParse(formText(formData, 'agentId'));
  if (!id.success) return formErrorState('Invalid agent.', {});
  const result = await apiSendNoContent('DELETE', `/api/v1/agents/${id.data}`);
  if (!result.ok) return apiErrorState(result.error, {});
  revalidatePath('/organization');
  revalidatePath(`/organization/agents/${id.data}`);
  redirect(`/organization${noticeQuery('agent-archived')}`);
}
