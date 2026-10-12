'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  BOARD_PROVIDERS,
  createImportBodySchema,
  createMcpConnectionBodySchema,
  enqueueResponseSchema,
  importPreviewResponseSchema,
  INTEGRATION_LIMITS,
  type ImportPreviewResponse,
  MAX_ACTIVE_PROJECTS_PER_ORGANIZATION,
  mcpConnectionSchema,
  PROJECT_NAME_MAX_LENGTH,
  previewImportBodySchema,
  projectDetailSchema,
  requestItemDetailsBodySchema,
  updateMcpConnectionBodySchema,
} from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import type { ApiError } from '../api/request';
import { tooLargeMessage } from '../integrations/import-copy';
import { noticeQuery } from '../notices';
import { type ActionState, BAD_SUBMISSION, type FieldErrors, apiErrorState, formErrorState, formText, formValues } from './state';

/**
 * MCP connections, boards and import (ADR 0019; MCP UX §4–§11). Field checks run here before the request, with the
 * spec's wording (§4.4); the API stays the authority. Secrets (token, client secret) are never echoed back in `values`.
 */

const SECRET_KEYS = ['token', 'clientSecret'];
const CHECK_FIELDS = 'Check the highlighted fields and try again.';

const uuid = (value: string) => {
  const parsed = z.uuid().safeParse(value);
  return parsed.success ? parsed.data : null;
};

function publicValues(formData: FormData): Record<string, string> {
  return Object.fromEntries(Object.entries(formValues(formData)).filter(([key]) => !SECRET_KEYS.includes(key)));
}

function detailString(details: unknown, key: string): string | undefined {
  if (typeof details !== 'object' || details === null || !(key in details)) return undefined;
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'string' ? value : undefined;
}

function detailNumber(details: unknown, key: string): number | undefined {
  if (typeof details !== 'object' || details === null || !(key in details)) return undefined;
  const value = (details as Record<string, unknown>)[key];
  return typeof value === 'number' ? value : undefined;
}

function detailIds(details: unknown, key: string): string[] {
  if (typeof details !== 'object' || details === null || !(key in details)) return [];
  const value = (details as Record<string, unknown>)[key];
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === 'string' && uuid(item) !== null) : [];
}

function fieldError(field: string, message: string, values: Record<string, string>, details?: Record<string, string>): ActionState {
  return { status: 'error', message: CHECK_FIELDS, fieldErrors: { [field]: [message] }, values, ...(details ? { details } : {}) };
}

function revalidateMcp(connectionId?: string | null): void {
  revalidatePath('/mcp');
  if (connectionId) revalidatePath(`/mcp/${connectionId}`);
  revalidatePath('/tasks/import');
}

const KEY_MISSING =
  'Servers can’t be added yet: this platform has no credential key. Whoever runs it sets INTEGRATION_CREDENTIALS_KEY on the API and the worker, then restarts both.';

// Add server (§4) ----------------------------------------------------------------------------------------------

function nameError(name: string): string | null {
  if (name.trim() === '') return 'Enter a name.';
  if (name.trim().length > INTEGRATION_LIMITS.connectionNameMax) return `Use at most ${INTEGRATION_LIMITS.connectionNameMax} characters.`;
  return null;
}

/** §4.4 URL rules, in the order a person fixes them. */
function urlError(raw: string): string | null {
  const value = raw.trim();
  if (value === '') return 'Enter the server’s URL.';
  if (value.length > INTEGRATION_LIMITS.urlMax) return 'Use at most 2,000 characters.';
  if (!URL.canParse(value) || new URL(value).protocol !== 'https:') return 'Use an https:// address. This platform doesn’t connect over plain http.';
  const url = new URL(value);
  if (url.username !== '' || url.password !== '') return 'Remove the user name and password from the address. Put the token in “API token” instead.';
  if (value.includes('#')) return 'Remove the part after “#”.';
  return null;
}

const SAFETY = 'For safety, paste it again.';

function tokenError(token: string): string | null {
  const value = token.trim();
  if (value === '') return 'Paste the API token.';
  if (value.length < INTEGRATION_LIMITS.tokenMin || value.length > INTEGRATION_LIMITS.tokenMax) {
    return 'A token is between 8 and 4,000 characters. Check that it was pasted whole.';
  }
  if (!/^[\x21-\x7e]+$/.test(value)) return 'Use the token exactly as issued, without spaces or line breaks.';
  return null;
}

/** §4.6 for add; the token is always cleared, so a token error says why. */
function addErrorState(error: ApiError, values: Record<string, string>): ActionState {
  const reason = detailString(error.details, 'reason');
  if (error.code === 'CONFLICT' && reason === 'name_taken') return fieldError('name', 'Another server already has this name. Choose a different one.', values);
  if (error.code === 'CONFLICT' && reason === 'connection_limit') {
    return formErrorState('This organization already has 20 servers, the most allowed. Delete one first.', values);
  }
  if (error.code === 'SERVICE_UNAVAILABLE') return formErrorState(KEY_MISSING, values);
  if (error.code === 'FORBIDDEN') return formErrorState('Only owners and admins can add servers. Your role may have changed; reload the page.', values);
  if (error.code === 'API_UNREACHABLE') return formErrorState('Can’t reach the API. Nothing was saved; try again.', values);
  const state = apiErrorState(error, values);
  if (state.status === 'error' && state.fieldErrors.token) state.fieldErrors.token = state.fieldErrors.token.map((message) => `${message} ${SAFETY}`);
  return state;
}

/**
 * Add an MCP server (§4). Bearer: success data `{connectionId, name}`; the dialog closes and focus goes to the new
 * row. OAuth: redirects to the server page, where sign-in continues (`?signin=started` focuses the Sign-in heading).
 */
export async function addMcpServerAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = publicValues(formData);
  const preset = formText(formData, 'preset');
  const name = formText(formData, 'name');
  const url = formText(formData, 'url');
  const authType = formText(formData, 'authType') === 'oauth' ? 'oauth' : 'bearer';
  const token = formText(formData, 'token');
  const clientId = formText(formData, 'clientId').trim();
  const clientSecret = formText(formData, 'clientSecret').trim();

  const fieldErrors: FieldErrors = {};
  if (preset === '') fieldErrors.preset = ['Choose a server, or “Another server”.'];
  const nameProblem = nameError(name);
  if (nameProblem) fieldErrors.name = [nameProblem];
  const urlProblem = urlError(url);
  if (urlProblem) fieldErrors.url = [urlProblem];
  if (authType === 'bearer') {
    const tokenProblem = tokenError(token);
    if (tokenProblem) fieldErrors.token = [`${tokenProblem} ${SAFETY}`];
  }
  if (Object.keys(fieldErrors).length > 0) return { status: 'error', message: CHECK_FIELDS, fieldErrors, values };

  const parsed = createMcpConnectionBodySchema.safeParse(
    authType === 'bearer'
      ? { name, url, authType, token }
      : { name, url, authType, ...(clientId ? { clientId } : {}), ...(clientSecret ? { clientSecret } : {}) },
  );
  if (!parsed.success) {
    const errors: FieldErrors = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.map(String).join('.') || '_form';
      (errors[key] ??= []).push(SECRET_KEYS.includes(key) ? `${issue.message}. ${SAFETY}` : issue.message);
    }
    return { status: 'error', message: CHECK_FIELDS, fieldErrors: errors, values };
  }
  const result = await apiSend('POST', '/api/v1/mcp-connections', parsed.data, mcpConnectionSchema);
  if (!result.ok) return addErrorState(result.error, values);
  revalidateMcp(result.data.id);
  if (parsed.data.authType === 'oauth') redirect(`/mcp/${result.data.id}?signin=started`);
  return {
    status: 'success',
    message: `${result.data.name} added. Checking the connection…`,
    data: { connectionId: result.data.id, name: result.data.name },
    announced: true,
  };
}

// Server page actions (§6) ---------------------------------------------------------------------------------------

/** §6.8 */
function detailErrorState(error: ApiError, values: Record<string, string>): ActionState {
  const reason = detailString(error.details, 'reason');
  switch (error.code) {
    case 'CONFLICT':
      if (reason === 'connection_disabled') return formErrorState('This server is disabled. Enable it first. The page has been refreshed.', values);
      if (reason === 'provider_tools_missing') {
        const provider = values.providerLabel ?? 'board';
        return fieldError(
          'boardProvider',
          `This server doesn’t offer the tools a ${provider} board needs, so it can’t be read as one. Test the connection if its tools changed.`,
          values,
        );
      }
      if (reason === 'name_taken') return fieldError('name', 'Another server already has this name.', values);
      if (reason === 'not_bearer') return formErrorState('This server uses OAuth sign-in, so it has no token to replace. Use Sign in again.', values);
      if (reason === 'not_oauth') return formErrorState('This server uses an API token, so it has no sign-in to restart. Replace the token instead.', values);
      return formErrorState(error.message, values);
    case 'VALIDATION_FAILED':
      if (reason === 'not_bearer') return formErrorState('This server uses OAuth sign-in, so it has no token to replace. Use Sign in again.', values);
      return apiErrorState(error, values);
    case 'SERVICE_UNAVAILABLE':
      return formErrorState(KEY_MISSING, values);
    case 'FORBIDDEN':
      return formErrorState('Only owners and admins can do this. Your role may have changed; reload the page.', values);
    case 'NOT_FOUND':
      return {
        status: 'error',
        message: 'This server no longer exists, or it belongs to another organization.',
        fieldErrors: {},
        values,
        link: { href: '/mcp', label: 'All MCP servers' },
      };
    case 'API_UNREACHABLE':
      return formErrorState('Can’t reach the API. Nothing was changed; try again.', values);
    default:
      return apiErrorState(error, values);
  }
}

function connectionIdOf(formData: FormData): string | null {
  return uuid(formText(formData, 'connectionId'));
}

async function patchConnection(connectionId: string, body: unknown, values: Record<string, string>): Promise<ActionState | null> {
  const parsed = updateMcpConnectionBodySchema.safeParse(body);
  if (!parsed.success) return formErrorState(BAD_SUBMISSION, values);
  const result = await apiSend('PATCH', `/api/v1/mcp-connections/${connectionId}`, parsed.data, mcpConnectionSchema);
  revalidateMcp(connectionId);
  return result.ok ? null : detailErrorState(result.error, values);
}

/** Test connection (§6.4): `{enqueued:false}` shows "Already queued" (REQ-43). */
export async function testMcpConnectionAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const connectionId = connectionIdOf(formData);
  if (!connectionId) return formErrorState(BAD_SUBMISSION, {});
  const result = await apiSend('POST', `/api/v1/mcp-connections/${connectionId}/test`, undefined, enqueueResponseSchema);
  revalidateMcp(connectionId);
  if (!result.ok) return detailErrorState(result.error, {});
  return { status: 'success', message: 'Checking the connection…', data: { enqueued: String(result.data.enqueued) }, announced: true };
}

/** Sign in again / Start sign-in again (§5.4): a new state; the section shows "Preparing". */
export async function reauthorizeMcpConnectionAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const connectionId = connectionIdOf(formData);
  if (!connectionId) return formErrorState(BAD_SUBMISSION, {});
  const result = await apiSendNoContent('POST', `/api/v1/mcp-connections/${connectionId}/reauthorize`);
  revalidateMcp(connectionId);
  if (!result.ok) {
    const reason = detailString(result.error.details, 'reason');
    if (result.error.code === 'CONFLICT' && reason === 'connection_disabled') return formErrorState('This server is disabled. Enable it first.', {});
    return detailErrorState(result.error, {});
  }
  return { status: 'success', message: 'Preparing sign-in…', announced: true };
}

/** Replace token (§6.7.1). The token is never echoed back. */
export async function replaceMcpTokenAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const connectionId = connectionIdOf(formData);
  if (!connectionId) return formErrorState(BAD_SUBMISSION, {});
  const values = publicValues(formData);
  const token = formText(formData, 'token');
  const problem = tokenError(token);
  if (problem) return fieldError('token', `${problem} ${SAFETY}`, values);
  const failed = await patchConnection(connectionId, { token: token.trim() }, values);
  if (failed) {
    if (failed.status === 'error' && failed.fieldErrors.token) failed.fieldErrors.token = failed.fieldErrors.token.map((m) => `${m} ${SAFETY}`);
    return failed;
  }
  return { status: 'success', message: 'Token replaced. Checking the connection…', announced: true };
}

/** Rename (§6.7.2). */
export async function renameMcpConnectionAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const connectionId = connectionIdOf(formData);
  if (!connectionId) return formErrorState(BAD_SUBMISSION, {});
  const values = publicValues(formData);
  const name = formText(formData, 'name');
  const problem = nameError(name);
  if (problem) return fieldError('name', problem, values);
  const failed = await patchConnection(connectionId, { name: name.trim() }, values);
  if (failed) return failed;
  return { status: 'success', message: `Renamed to ${name.trim()}.`, data: { name: name.trim() }, announced: true };
}

/** Change board type (§6.7.3). */
export async function changeBoardTypeAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const connectionId = connectionIdOf(formData);
  const provider = formText(formData, 'boardProvider');
  if (!connectionId || !(BOARD_PROVIDERS as readonly string[]).includes(provider)) return formErrorState(BAD_SUBMISSION, {});
  const values = publicValues(formData);
  const failed = await patchConnection(connectionId, { boardProvider: provider }, values);
  if (failed) return failed;
  return { status: 'success', message: '', data: { boardProvider: provider }, announced: true };
}

/** Disable / Enable (§6.4): unconfirmed, reversible. */
export async function setMcpConnectionEnabledAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const connectionId = connectionIdOf(formData);
  const enabled = formText(formData, 'enabled');
  if (!connectionId || (enabled !== 'true' && enabled !== 'false')) return formErrorState(BAD_SUBMISSION, {});
  const failed = await patchConnection(connectionId, { enabled: enabled === 'true' }, {});
  if (failed) return failed;
  return { status: 'success', message: '', data: { enabled }, announced: true };
}

/** Delete with the typed name (§6.7.4): exact after trimming outer spaces; a 404 counts as done. */
export async function deleteMcpConnectionAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const connectionId = connectionIdOf(formData);
  const name = formText(formData, 'name');
  if (!connectionId || !name) return formErrorState(BAD_SUBMISSION, {});
  const values = publicValues(formData);
  if (formText(formData, 'confirmName').trim() !== name) return fieldError('confirmName', `That doesn’t match. Type ${name} exactly.`, values);
  const result = await apiSendNoContent('DELETE', `/api/v1/mcp-connections/${connectionId}`);
  if (!result.ok && result.error.code !== 'NOT_FOUND') return detailErrorState(result.error, values);
  revalidateMcp(connectionId);
  revalidatePath('/projects');
  redirect(`/mcp${noticeQuery('mcp-server-deleted')}`);
}

// Boards (§6.5, §10) -------------------------------------------------------------------------------------------

export type EnqueueOutcome = { ok: true; enqueued: boolean } | { ok: false; message: string; reason?: string };

/** Refresh a board from its provider (REQ-18; also the Select step's once-per-visit stale refresh, C-29). */
export async function syncBoardAction(boardId: string, connectionId?: string): Promise<EnqueueOutcome> {
  const id = uuid(boardId);
  if (!id) return { ok: false, message: BAD_SUBMISSION };
  const result = await apiSend('POST', `/api/v1/external-boards/${id}/sync`, undefined, enqueueResponseSchema);
  revalidateMcp(connectionId ? uuid(connectionId) : null);
  if (result.ok) return { ok: true, enqueued: result.data.enqueued };
  const state = detailErrorState(result.error, {});
  const reason = detailString(result.error.details, 'reason');
  return { ok: false, message: state.status === 'error' ? state.message : result.error.message, ...(reason ? { reason } : {}) };
}

/** The Review step's ticket details request (Amendment 2, UX §18). */
export async function requestItemDetailsAction(boardId: string, itemIds: string[]): Promise<EnqueueOutcome> {
  const id = uuid(boardId);
  const parsed = requestItemDetailsBodySchema.safeParse({ itemIds });
  if (!id || !parsed.success) return { ok: false, message: BAD_SUBMISSION };
  const result = await apiSend('POST', `/api/v1/external-boards/${id}/details`, parsed.data, enqueueResponseSchema);
  if (result.ok) return { ok: true, enqueued: result.data.enqueued };
  const reason = detailString(result.error.details, 'reason');
  return { ok: false, message: result.error.code === 'API_UNREACHABLE' ? 'Can’t reach the API.' : result.error.message, ...(reason ? { reason } : {}) };
}

// Import (§11) -------------------------------------------------------------------------------------------------

export type PreviewOutcome = { ok: true; preview: ImportPreviewResponse } | { ok: false; code: string; reason?: string; message: string };

/** The brief the import would store (§11.2); the API stays its only author. */
export async function previewImportAction(input: { boardId: string; itemIds: string[]; note: string }): Promise<PreviewOutcome> {
  const note = input.note.trim();
  const parsed = previewImportBodySchema.safeParse({ boardId: input.boardId, itemIds: input.itemIds, ...(note ? { note } : {}) });
  if (!parsed.success) return { ok: false, code: 'VALIDATION_FAILED', message: BAD_SUBMISSION };
  const result = await apiSend('POST', '/api/v1/imports/preview', parsed.data, importPreviewResponseSchema);
  if (result.ok) return { ok: true, preview: result.data };
  const reason = detailString(result.error.details, 'reason');
  return { ok: false, code: result.error.code, message: result.error.message, ...(reason ? { reason } : {}) };
}

function activeLimit(details: unknown): number {
  return detailNumber(details, 'limit') ?? MAX_ACTIVE_PROJECTS_PER_ORGANIZATION;
}

/** §11.5 */
function importErrorState(error: ApiError, values: Record<string, string>): ActionState {
  const reason = detailString(error.details, 'reason');
  const withDetails = (state: ActionState, details: Record<string, string>): ActionState => (state.status === 'error' ? { ...state, details } : state);
  switch (error.code) {
    case 'NOT_FOUND':
      if (reason === 'items_not_found') {
        const missing = detailIds(error.details, 'missingItemIds');
        const count = detailNumber(error.details, 'missingCount') ?? missing.length;
        return withDetails(formErrorState(error.message, values), { reason: 'items_not_found', missingItemIds: missing.join(','), missingCount: String(count) });
      }
      return withDetails(formErrorState(error.message, values), { reason: 'board_not_found' });
    case 'NO_CEO_AGENT':
      return {
        status: 'error',
        message: 'No CEO agent can take this brief. Register a CEO agent, or re-enable one that is disabled or suspended, then create the project again.',
        fieldErrors: {},
        values,
        link: { href: '/organization/agents/new', label: 'Register agent' },
      };
    case 'TOO_MANY_ACTIVE_PROJECTS':
      return formErrorState(
        `You already have ${activeLimit(error.details)} open projects (in progress, paused or cancelling). Finish or cancel one before starting another.`,
        values,
      );
    case 'VALIDATION_FAILED':
      if (reason === 'brief_too_large') {
        return withDetails(formErrorState(tooLargeMessage(detailNumber(error.details, 'length') ?? 0), values), { reason: 'brief_too_large' });
      }
      return apiErrorState(error, values);
    case 'CONFLICT':
      if (reason === 'no_board_provider') {
        return {
          status: 'error',
          message: 'This server is no longer a task board this platform imports from. Choose another board.',
          fieldErrors: {},
          values,
          link: { href: '/tasks/import', label: 'Choose another board' },
        };
      }
      if (reason === 'idempotency_key_reused') {
        return withDetails(
          formErrorState('This request changed after it was first sent. Create the project again to send the current version.', values),
          { reason: 'idempotency_key_reused' },
        );
      }
      if (reason === 'details_pending') {
        return withDetails(formErrorState('Ticket details are still loading. Wait for them, then create the project.', values), { reason: 'details_pending' });
      }
      return apiErrorState(error, values);
    case 'FORBIDDEN':
      return formErrorState('Only owners and admins can import tasks. Your role may have changed; reload the page.', values);
    case 'API_UNREACHABLE':
      return formErrorState('Can’t reach the API. Nothing was created yet; your name and note are still here. Try again.', values);
    default:
      return apiErrorState(error, values);
  }
}

/**
 * Create the project (§11.5). `itemIds` is a comma-separated hidden field in selection order; `idempotencyKey` is the
 * Review step's key for this body (M-13, C-6). Success clears nothing here: the client clears its selection when the
 * redirect lands.
 */
export async function createImportAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = publicValues(formData);
  const projectName = formText(formData, 'projectName');
  const trimmedName = projectName.trim();
  if (trimmedName === '') return fieldError('projectName', 'Enter a name.', values);
  if (trimmedName.length > PROJECT_NAME_MAX_LENGTH) return fieldError('projectName', `Use at most ${PROJECT_NAME_MAX_LENGTH} characters.`, values);
  const note = formText(formData, 'note').trim();
  const itemIds = formText(formData, 'itemIds').split(',').filter((id) => id !== '');
  const parsed = createImportBodySchema.safeParse({
    boardId: formText(formData, 'boardId'),
    itemIds,
    projectName: trimmedName,
    idempotencyKey: formText(formData, 'idempotencyKey'),
    ...(note ? { note } : {}),
  });
  if (!parsed.success) {
    const fieldErrors: FieldErrors = {};
    for (const issue of parsed.error.issues) {
      const key = issue.path.map(String)[0] ?? '_form';
      if (key === 'note' || key === 'projectName') (fieldErrors[key] ??= []).push(issue.message);
    }
    return Object.keys(fieldErrors).length > 0 ? { status: 'error', message: CHECK_FIELDS, fieldErrors, values } : formErrorState(BAD_SUBMISSION, values);
  }
  const result = await apiSend('POST', '/api/v1/imports', parsed.data, projectDetailSchema);
  if (!result.ok) return importErrorState(result.error, values);
  revalidatePath('/projects');
  revalidatePath('/tasks');
  redirect(`/projects/${result.data.id}${noticeQuery('project-imported')}`);
}
