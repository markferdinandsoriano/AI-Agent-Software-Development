'use server';

import { revalidatePath } from 'next/cache';
import { z } from 'zod';
import { MAX_ACTIVE_PROJECTS_PER_ORGANIZATION, projectDetailSchema, retryTaskResponseSchema } from '@aico/shared';
import { apiSend } from '../api/client';
import type { ApiError } from '../api/request';
import { projectStatusBadge } from '../projects/format';
import { type ActionState, BAD_SUBMISSION, apiErrorState, formErrorState, formText } from './state';

type Control = 'pause' | 'resume' | 'cancel';

const SUCCESS: ActionState = { status: 'success', message: '', announced: true };
const UNREACHABLE = 'Can’t reach the API. Nothing was changed; try again.';
const FORBIDDEN = 'Only owners and admins can do this. Your role may have changed; reload the page.';
const BUDGET_LINK = { href: '/budget', label: 'Open Budget and Usage' };
const ORG_LIMIT = 'the organization has reached its daily cost limit. It resets at 00:00 UTC, or the owner can raise it on Budget and Usage.';

function detail(details: unknown, key: string): unknown {
  return typeof details === 'object' && details !== null && key in details ? (details as Record<string, unknown>)[key] : undefined;
}

function openLimit(details: unknown): number {
  const limit = detail(details, 'limit');
  return typeof limit === 'number' ? limit : MAX_ACTIVE_PROJECTS_PER_ORGANIZATION;
}

function statusWord(details: unknown): string {
  const status = detail(details, 'status');
  return typeof status === 'string' ? projectStatusBadge(status).label.toLowerCase() : 'in a state that doesn’t allow it';
}

function withLink(message: string, link: { href: string; label: string }): ActionState {
  return { status: 'error', message, fieldErrors: {}, values: {}, link };
}

/** Form-level wording for a refused control (ux spec §2.10). */
function controlErrorState(control: Control, error: ApiError): ActionState {
  switch (error.code) {
    case 'CONFLICT':
      if (control === 'cancel') return formErrorState('This project has already finished, so it can’t be cancelled. The page has been refreshed.', {});
      return formErrorState(
        `This project can’t be ${control === 'pause' ? 'paused' : 'resumed'} because it’s ${statusWord(error.details)}. The page has been refreshed.`,
        {},
      );
    case 'ORG_BUDGET_EXCEEDED':
      return withLink(`Can’t resume: ${ORG_LIMIT}`, BUDGET_LINK);
    case 'TOO_MANY_ACTIVE_PROJECTS':
      return formErrorState(
        `Can’t resume: ${openLimit(error.details)} projects are already open (in progress, paused or cancelling). Finish or cancel one first.`,
        {},
      );
    case 'FORBIDDEN':
      return formErrorState(FORBIDDEN, {});
    case 'API_UNREACHABLE':
      return formErrorState(UNREACHABLE, {});
    default:
      return apiErrorState(error, {});
  }
}

function revalidateProject(projectId: string): void {
  revalidatePath(`/projects/${projectId}`);
  revalidatePath('/projects');
  revalidatePath('/tasks');
}

async function control(action: Control, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const projectId = z.uuid().safeParse(formText(formData, 'projectId'));
  if (!projectId.success) return formErrorState(BAD_SUBMISSION, {});
  const result = await apiSend('POST', `/api/v1/projects/${projectId.data}/${action}`, undefined, projectDetailSchema);
  if (!result.ok) {
    // Most refusals mean the status changed under the user: show the page as it is now.
    if (result.error.status === 409) revalidateProject(projectId.data);
    return controlErrorState(action, result.error);
  }
  revalidateProject(projectId.data);
  return SUCCESS;
}

export async function pauseProjectAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  return control('pause', formData);
}

export async function resumeProjectAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  return control('resume', formData);
}

export async function cancelProjectAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  return control('cancel', formData);
}

function retryErrorState(error: ApiError, agent: { id: string | null; name: string }): ActionState {
  switch (error.code) {
    case 'TASK_NOT_RETRYABLE':
      return formErrorState(
        detail(error.details, 'reason') === 'blocked_reason'
          ? 'Tasks blocked for this reason can’t be retried.'
          : 'This task can’t be retried now because its status changed. The page has been refreshed.',
        {},
      );
    case 'AGENT_UNAVAILABLE': {
      const state = detail(error.details, 'agentState');
      if (state === 'archived') {
        return withLink('This agent is archived. Assign the work to another agent.', { href: '/organization', label: 'Open Organization' });
      }
      if (state === 'unassigned') {
        return withLink('No agent can take this task. Assign the work to an enabled agent.', { href: '/organization', label: 'Open Organization' });
      }
      const message =
        state === 'disabled'
          ? 'The assigned agent is disabled. Enable it first.'
          : state === 'suspended'
            ? 'The assigned agent is suspended. Re-enable it first.'
            : // Missing or unknown state (an older or newer API): the generic wording.
              `Can’t retry: ${agent.name} is disabled, suspended or archived. Re-enable it, then try again.`;
      return agent.id ? withLink(message, { href: `/organization/agents/${agent.id}`, label: `Open ${agent.name}` }) : formErrorState(message, {});
    }
    case 'AGENT_BUDGET_EXCEEDED': {
      const message = `Can’t retry: ${agent.name} has reached its daily cost limit. It resets at 00:00 UTC, or raise the agent’s limit.`;
      return agent.id ? withLink(message, { href: `/organization/agents/${agent.id}/edit`, label: `Edit ${agent.name}` }) : formErrorState(message, {});
    }
    case 'ORG_BUDGET_EXCEEDED':
      return withLink(`Can’t retry: ${ORG_LIMIT}`, BUDGET_LINK);
    case 'PROJECT_CANCELLED':
      return formErrorState('Can’t retry: this project was cancelled.', {});
    case 'TOO_MANY_ACTIVE_PROJECTS':
      return formErrorState(
        `Can’t retry: retrying reopens this project, and ${openLimit(error.details)} projects are already open (in progress, paused or cancelling). Finish or cancel one first.`,
        {},
      );
    case 'FORBIDDEN':
      return formErrorState(FORBIDDEN, {});
    case 'API_UNREACHABLE':
      return formErrorState(UNREACHABLE, {});
    default:
      return apiErrorState(error, {});
  }
}

/** POST /tasks/:id/retry (REQ-14). The agent fields only shape the error wording. */
export async function retryTaskAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const projectId = z.uuid().safeParse(formText(formData, 'projectId'));
  const taskId = z.uuid().safeParse(formText(formData, 'taskId'));
  if (!projectId.success || !taskId.success) return formErrorState(BAD_SUBMISSION, {});
  const agentId = z.uuid().safeParse(formText(formData, 'agentId'));
  const agent = { id: agentId.success ? agentId.data : null, name: formText(formData, 'agentName') || 'The assigned agent' };
  const result = await apiSend('POST', `/api/v1/tasks/${taskId.data}/retry`, undefined, retryTaskResponseSchema);
  if (!result.ok) {
    if (result.error.status === 409) revalidateProject(projectId.data);
    return retryErrorState(result.error, agent);
  }
  revalidateProject(projectId.data);
  return SUCCESS;
}
