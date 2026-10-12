'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { z } from 'zod';
import {
  connectGitHubBodySchema,
  createBranchBodySchema,
  createBranchResponseSchema,
  githubConnectionSchema,
  githubRepositoryIdSchema,
  linkRepositoryBodySchema,
  repositorySummarySchema,
  setTargetBranchBodySchema,
} from '@aico/shared';
import { apiSend, apiSendNoContent } from '../api/client';
import { type ApiError, GITHUB_TIMEOUT_MS } from '../api/request';
import { errorDetails, formatRetry, INTEGRATIONS_PATH, permissionWord, statusDetailShort } from '../github/format';
import { branchNameMessage, ownerMessage, shaMessage, tokenMessage } from '../github/validation';
import { noticeQuery } from '../notices';
import { projectStatusBadge } from '../projects/format';
import { type ActionState, BAD_SUBMISSION, type FieldErrors, formErrorState, formText, formValues } from './state';

/**
 * GitHub connection, link, branch and target-branch actions (GitHub connection ux §7, §4, §6, §8, §14). Every call to a
 * GitHub-backed route waits up to 30 s (C-26). The token is read from the form once, sent in the PUT body, and never
 * put into any returned state (`formValues` drops it, C-25).
 */

const timeout = { timeoutMs: GITHUB_TIMEOUT_MS };
const FORBIDDEN_CONNECTION = 'Only owners and admins can manage the GitHub connection. Your role may have changed; reload the page.';
const FORBIDDEN = 'Only owners and admins can do this. Your role may have changed; reload the page.';
const UNREACHABLE = 'Can’t reach the API. Nothing changed; try again.';
const INTEGRATIONS_LINK = { href: INTEGRATIONS_PATH, label: 'Settings → Integrations' };

const fieldState = (message: string, fieldErrors: FieldErrors, values: Record<string, string>, extra: Partial<Extract<ActionState, { status: 'error' }>> = {}): ActionState => ({
  status: 'error',
  message,
  fieldErrors,
  values,
  ...extra,
});
const formState = (message: string, values: Record<string, string>, extra: Partial<Extract<ActionState, { status: 'error' }>> = {}): ActionState =>
  fieldState(message, {}, values, extra);
const CHECK_FIELDS = 'Check the highlighted fields and try again.';

/** The §14.2 copy every GitHub write shares; null when the caller must decide (field-level reasons). */
function sharedWriteError(error: ApiError, values: Record<string, string>, unknownOutcome: string): ActionState | null {
  const details = errorDetails(error);
  switch (error.code) {
    case 'API_TIMEOUT':
      return formState(`GitHub didn’t answer in time, so we don’t know whether ${unknownOutcome}. Reload the page to see the current state.`, values, { reload: true });
    case 'API_UNREACHABLE':
      return formState(UNREACHABLE, values);
    case 'FORBIDDEN':
      return formState(FORBIDDEN, values);
    case 'GITHUB_NOT_CONNECTED':
      return formState(`GitHub isn’t connected${details.githubOwner ? ` for ${details.githubOwner}` : ''}. An owner or admin can connect it in Settings → Integrations.`, values, { link: INTEGRATIONS_LINK });
    case 'GITHUB_CONNECTION_INVALID':
      return formState(`The GitHub connection isn’t working: ${statusDetailShort(details.statusDetail, 'the GitHub owner')}. Fix it in Settings → Integrations.`, values, {
        link: INTEGRATIONS_LINK,
      });
    case 'GITHUB_PERMISSION_MISSING':
      return formState(
        `The token lacks the ${permissionWord(details.permission) ?? 'required'} permission for this. Add it on GitHub, then choose Verify again in Settings → Integrations.`,
        values,
        { link: INTEGRATIONS_LINK },
      );
    case 'RATE_LIMITED':
      if (details.reason === 'github_proxy_limit') return formState('GitHub was asked too often in the last minute for this organization. Try again in a minute. Nothing changed.', values);
      return formState(`GitHub asked to slow down. Try again in ${formatRetry(details.retryAfterSeconds ?? 60)}. Nothing changed.`, values);
    case 'SERVICE_UNAVAILABLE':
      if (details.reason === 'credentials_key_missing') {
        return formState('AI Company can’t use GitHub tokens yet: the server has no encryption key. Whoever runs AI Company must set INTEGRATION_CREDENTIALS_KEY on the API and the worker. Nothing changed.', values);
      }
      return formState('GitHub didn’t respond, so nothing changed. Try again.', values);
    default:
      return null;
  }
}

// Connection (§7, §8.5, §8.6, §14.1) ------------------------------------------------------------------------------

/** PUT /github/connection: connect (`mode=connect`) or replace the token (`mode=replace`). The token field is never echoed. */
export async function connectGitHubAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const owner = formText(formData, 'owner').trim();
  const token = formText(formData, 'token').trim();
  const replace = formText(formData, 'mode') === 'replace';
  const currentOwner = formText(formData, 'currentOwner');
  const fieldErrors: FieldErrors = {};
  const ownerProblem = ownerMessage(owner);
  const tokenProblem = tokenMessage(token);
  if (ownerProblem) fieldErrors.owner = [ownerProblem];
  if (tokenProblem) fieldErrors.token = [tokenProblem];
  const parsed = connectGitHubBodySchema.safeParse({ owner, token });
  if (ownerProblem || tokenProblem || !parsed.success) return fieldState(CHECK_FIELDS, fieldErrors, values);

  const result = await apiSend('PUT', '/api/v1/github/connection', parsed.data, githubConnectionSchema, timeout);
  if (!result.ok) {
    const { error } = result;
    const details = errorDetails(error);
    switch (error.code) {
      case 'VALIDATION_FAILED':
        return fieldState(CHECK_FIELDS, { token: ['This doesn’t look like a fine-grained token. Copy the whole token from GitHub; it starts with github_pat_.'] }, values);
      case 'GITHUB_TOKEN_REJECTED':
        return fieldState(CHECK_FIELDS, { token: ['GitHub didn’t accept this token. It may be mistyped, expired or revoked. Copy it again from GitHub, or create a new one.'] }, values);
      case 'GITHUB_OWNER_INVALID':
        return fieldState(
          CHECK_FIELDS,
          {
            owner: [
              details.reason === 'not_token_user'
                ? `“${owner}” is a personal account, and this token belongs to a different account. A personal account can be connected only with its own token. For an organization, enter the organization’s name.`
                : `GitHub has no user or organization named “${owner}”.`,
            ],
          },
          values,
        );
      case 'GITHUB_PERMISSION_MISSING':
        return fieldState(
          CHECK_FIELDS,
          { token: [`The token lacks the ${permissionWord(details.permission) ?? 'required'} permission (read and write). Edit the token’s permissions on GitHub, then connect again.`] },
          values,
        );
      case 'CONFLICT':
        if (details.reason === 'github_owner_change_blocked') {
          const current = currentOwner || 'the connected GitHub owner';
          return fieldState(CHECK_FIELDS, { owner: [`This organization has repositories under ${current}, so the GitHub owner can’t change. Use a token for ${current}.`] }, values);
        }
        revalidatePath(INTEGRATIONS_PATH);
        return formState('The GitHub connection changed while this was being saved. The page has been refreshed; try again.', values);
      case 'RATE_LIMITED':
        if (details.reason === 'github_rate_limited') return formState(`GitHub asked to slow down. Try again in ${formatRetry(details.retryAfterSeconds ?? 60)}. Nothing was saved.`, values);
        return formState(
          `Too many connection attempts for this organization in the last hour. Try again ${details.retryAfterSeconds ? `in ${formatRetry(details.retryAfterSeconds)}` : 'later this hour'}. Nothing was saved.`,
          values,
        );
      case 'SERVICE_UNAVAILABLE':
        if (details.reason === 'credentials_key_missing') {
          return formState(
            'AI Company can’t store GitHub tokens yet: the server has no encryption key. Whoever runs AI Company must set INTEGRATION_CREDENTIALS_KEY on the API and the worker. Nothing was saved.',
            values,
          );
        }
        return formState('GitHub didn’t respond. Nothing was saved; try again.', values);
      case 'API_TIMEOUT':
        return formState('GitHub didn’t answer in time, so we don’t know whether the connection was saved. Reload the page to see it.', values, { reload: true });
      case 'FORBIDDEN':
        return formState(FORBIDDEN_CONNECTION, values);
      case 'API_UNREACHABLE':
        return formState('Can’t reach the API. Nothing was saved. Paste the token again and retry.', values);
      default:
        return formState(error.message, values);
    }
  }
  revalidatePath(INTEGRATIONS_PATH);
  revalidatePath('/repositories');
  const connection = result.data;
  if (!connection.connected) return { status: 'success', message: 'GitHub disconnected.' };
  return {
    status: 'success',
    message: replace ? `GitHub token replaced. It ends in ${connection.tokenLast4 ?? '****'}.` : `GitHub connected: ${connection.ownerLogin}.`,
    announced: true,
  };
}

const STALE_CONNECTION = 'The GitHub connection was already removed, perhaps by another admin. The page has been refreshed.';

/** POST /github/connection/verify: a read-only check (no dialog). Announces the result; focus stays on the button. */
export async function verifyGitHubAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const result = await apiSend('POST', '/api/v1/github/connection/verify', undefined, githubConnectionSchema, timeout);
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') {
      revalidatePath(INTEGRATIONS_PATH);
      return formState(STALE_CONNECTION, {}, { reason: 'stale' });
    }
    if (result.error.code === 'API_TIMEOUT') return formState('GitHub didn’t answer in time, so the check didn’t finish. Nothing changed; try again.', {});
    if (result.error.code === 'FORBIDDEN') return formState(FORBIDDEN_CONNECTION, {});
    if (result.error.code === 'CONFLICT') {
      revalidatePath(INTEGRATIONS_PATH);
      return formState('The GitHub connection changed while it was being checked. The page has been refreshed; try again.', {});
    }
    return sharedWriteError(result.error, {}, 'the check finished') ?? formState(result.error.message, {});
  }
  revalidatePath(INTEGRATIONS_PATH);
  revalidatePath('/repositories');
  const connection = result.data;
  if (!connection.connected) return { status: 'success', message: STALE_CONNECTION, announced: true };
  return {
    status: 'success',
    message:
      connection.status === 'active'
        ? 'GitHub connection checked: working.'
        : `GitHub connection checked: not working, ${statusDetailShort(connection.statusDetail, connection.ownerLogin)}.`,
    announced: true,
  };
}

/** DELETE /github/connection (§8.6). */
export async function disconnectGitHubAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const result = await apiSendNoContent('DELETE', '/api/v1/github/connection');
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') {
      revalidatePath(INTEGRATIONS_PATH);
      revalidatePath('/repositories');
      return { status: 'success', message: 'GitHub was already disconnected, perhaps by another admin. The page has been refreshed.', announced: true };
    }
    if (result.error.code === 'FORBIDDEN') return formState(FORBIDDEN_CONNECTION, {});
    if (result.error.code === 'API_UNREACHABLE') return formState(UNREACHABLE, {});
    if (result.error.code === 'API_TIMEOUT') return formState('The API didn’t answer in time, so we don’t know whether GitHub was disconnected. Reload the page to see it.', {}, { reload: true });
    return formState(result.error.message, {});
  }
  revalidatePath(INTEGRATIONS_PATH);
  revalidatePath('/repositories');
  return { status: 'success', message: 'GitHub disconnected.', announced: true };
}

// Link (§4) -------------------------------------------------------------------------------------------------------

const PROJECT_REASONS = new Set(['project_repository_exists', 'project_coding_started', 'project_not_open']);

/**
 * POST /projects/:id/repository/link (§4.6). Field errors name the field at fault; the reason travels back so the
 * dialog can recover in place (offer the existing branch, refresh the project list, disable a linked repository).
 */
export async function linkRepositoryAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const projectId = formText(formData, 'projectId');
  const githubRepositoryId = formText(formData, 'githubRepositoryId');
  const mode = formText(formData, 'targetMode') === 'existing' ? 'existing' : 'create';
  const newBranchName = formText(formData, 'newBranchName').trim();
  const existingBranch = formText(formData, 'existingBranch');
  const defaultBranch = formText(formData, 'defaultBranch');
  const fullName = formText(formData, 'fullName') || 'the repository';
  const projectName = formText(formData, 'projectName') || 'the project';
  const login = formText(formData, 'ownerLogin') || 'the GitHub owner';

  const fieldErrors: FieldErrors = {};
  if (!z.uuid().safeParse(projectId).success) fieldErrors.projectId = ['Choose a project.'];
  if (!githubRepositoryIdSchema.safeParse(githubRepositoryId).success) fieldErrors.githubRepositoryId = ['Choose a repository.'];
  if (mode === 'create') {
    const problem = branchNameMessage(newBranchName);
    if (problem) fieldErrors.newBranchName = [problem];
  } else if (existingBranch === '') {
    fieldErrors.existingBranch = ['Choose a branch.'];
  }
  const body = {
    githubRepositoryId,
    targetBranch: mode === 'create' ? { create: { name: newBranchName, from: defaultBranch } } : { existing: existingBranch },
  };
  const parsed = linkRepositoryBodySchema.safeParse(body);
  if (Object.keys(fieldErrors).length > 0 || !parsed.success) {
    if (Object.keys(fieldErrors).length === 0) return formState('Choose the repository again: its default branch couldn’t be read.', values);
    return fieldState(CHECK_FIELDS, fieldErrors, values);
  }

  const result = await apiSend('POST', `/api/v1/projects/${projectId}/repository/link`, parsed.data, repositorySummarySchema, timeout);
  if (!result.ok) {
    const { error } = result;
    const details = errorDetails(error);
    const reason = details.reason;
    if (error.code === 'CONFLICT' && reason !== undefined) {
      if (PROJECT_REASONS.has(reason)) {
        revalidatePath('/repositories');
        const message =
          reason === 'project_repository_exists'
            ? `“${projectName}” already has a repository. The project list has been refreshed.`
            : reason === 'project_coding_started'
              ? `Engineering work on “${projectName}” has started, so AI Company is creating its repository. A repository can be linked only before that.`
              : `Only active or paused projects can be linked. “${projectName}” is ${projectStatusBadge(formText(formData, 'projectStatus') || 'cancelled').label.toLowerCase()}.`;
        return fieldState(CHECK_FIELDS, { projectId: [message] }, values, { reason });
      }
      if (reason === 'repository_already_linked') return fieldState(CHECK_FIELDS, { githubRepositoryId: [`${fullName} is already linked to another project in this organization.`] }, values, { reason });
      // GitHub refuses an exact name and a directory/file conflict alike (`aico` blocks `aico/x`), so the copy covers both;
      // the dialog offers the existing branch only when that exact name is in the repository's branch list (QA D2).
      if (reason === 'branch_exists') {
        return fieldState(
          CHECK_FIELDS,
          { newBranchName: [`A branch named ${newBranchName} already exists in ${fullName}, or an existing branch’s name conflicts with it (for example aico when creating aico/x).`] },
          values,
          { reason },
        );
      }
      if (reason === 'target_branch_protected') {
        return fieldState(
          CHECK_FIELDS,
          { existingBranch: [`${existingBranch} is already protected on GitHub by rules AI Company didn’t set. AI Company won’t replace them. Choose another branch or create a new one.`] },
          values,
          { reason },
        );
      }
    }
    if (error.code === 'NOT_FOUND') {
      if (reason === 'github_not_found') {
        return fieldState(CHECK_FIELDS, { githubRepositoryId: [`GitHub doesn’t find this repository under ${login} any more, or the token can’t reach it. Choose another one.`] }, values, { reason });
      }
      if (reason === 'branch_not_found') {
        const branch = mode === 'existing' ? existingBranch : defaultBranch;
        return fieldState(CHECK_FIELDS, { [mode === 'existing' ? 'existingBranch' : 'newBranchName']: [`${branch} no longer exists on GitHub. The list has been refreshed.`] }, values, { reason });
      }
      return formState('This project no longer exists, or it belongs to another organization.', values);
    }
    if (error.code === 'VALIDATION_FAILED') return fieldState(CHECK_FIELDS, mode === 'create' ? { newBranchName: [error.message] } : { existingBranch: [error.message] }, values);
    if (error.code === 'GITHUB_NOT_CONNECTED' || error.code === 'GITHUB_CONNECTION_INVALID') {
      const shared = sharedWriteError(error, values, '');
      return shared && shared.status === 'error' ? { ...shared, reason: 'connection' } : formState(error.message, values);
    }
    return (
      sharedWriteError(
        error,
        values,
        `the repository was linked${mode === 'create' ? ' or the branch created' : ''}`,
      ) ?? formState(error.message, values)
    );
  }
  revalidatePath('/repositories');
  revalidatePath(`/projects/${projectId}`);
  return { status: 'success', message: `${fullName} linked to “${projectName}”. Checking it now.`, data: { repositoryId: result.data.id }, announced: true };
}

/** POST /repositories/:id/link/retry: "Check again" (§6.2.4). */
export async function retryLinkAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const repositoryId = formText(formData, 'repositoryId');
  const name = formText(formData, 'name') || 'the repository';
  if (!z.uuid().safeParse(repositoryId).success) return formState(BAD_SUBMISSION, {});
  const result = await apiSend('POST', `/api/v1/repositories/${repositoryId}/link/retry`, undefined, repositorySummarySchema, timeout);
  revalidatePath(`/repositories/${repositoryId}`);
  if (!result.ok) {
    const { error } = result;
    if (error.code === 'CONFLICT' && errorReason(error) === 'repository_not_failed') return formState('The repository isn’t failing any more, so there’s nothing to check again. The page has been refreshed.', {});
    if (error.code === 'NOT_FOUND') return formState('This repository no longer exists, or it belongs to another organization.', {});
    return sharedWriteError(error, {}, 'the check was requested') ?? formState(error.message, {});
  }
  revalidatePath('/repositories');
  return { status: 'success', message: `Checking ${name} again.`, announced: true };
}

/** DELETE /projects/:id/repository/link: "Remove link" (§8.3). Navigates to the list with a notice. */
export async function removeLinkAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const projectId = formText(formData, 'projectId');
  const repositoryId = formText(formData, 'repositoryId');
  if (!z.uuid().safeParse(projectId).success) return formState(BAD_SUBMISSION, {});
  const result = await apiSendNoContent('DELETE', `/api/v1/projects/${projectId}/repository/link`);
  if (!result.ok) {
    const { error } = result;
    if (error.code === 'CONFLICT') {
      if (z.uuid().safeParse(repositoryId).success) revalidatePath(`/repositories/${repositoryId}`);
      if (errorReason(error) === 'repository_in_use') {
        return formState('This repository already has pull requests, defects or releases, so the link stays. Fix the repository and choose Check again.', {});
      }
      if (errorReason(error) === 'repository_not_failed') {
        return formState('The repository passed its check in the meantime, so the link can’t be removed. The page has been refreshed.', {});
      }
    }
    if (error.code === 'NOT_FOUND') return formState('This repository no longer exists, or it belongs to another organization.', {});
    if (error.code === 'API_TIMEOUT') return formState('The API didn’t answer in time, so we don’t know whether the link was removed. Reload the page to see it.', {}, { reload: true });
    return sharedWriteError(error, {}, 'the link was removed') ?? formState(error.message, {});
  }
  revalidatePath('/repositories');
  revalidatePath(`/projects/${projectId}`);
  redirect(`/repositories${noticeQuery('link-removed')}`);
}

// Branches and target branch (§8.1, §8.2) ------------------------------------------------------------------------

/** POST /repositories/:id/branches (§8.1): from a branch or a full commit SHA. */
export async function createBranchAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const values = formValues(formData);
  const repositoryId = formText(formData, 'repositoryId');
  const name = formText(formData, 'name').trim();
  const fromMode = formText(formData, 'fromMode') === 'sha' ? 'sha' : 'branch';
  const fromBranch = formText(formData, 'fromBranch');
  const fromSha = formText(formData, 'fromSha').trim();
  if (!z.uuid().safeParse(repositoryId).success) return formState(BAD_SUBMISSION, values);
  const fieldErrors: FieldErrors = {};
  const nameProblem = branchNameMessage(name);
  if (nameProblem) fieldErrors.name = [nameProblem];
  if (fromMode === 'sha') {
    const problem = shaMessage(fromSha);
    if (problem) fieldErrors.fromSha = [problem];
  } else if (fromBranch === '') {
    fieldErrors.fromBranch = ['Choose a branch.'];
  }
  const parsed = createBranchBodySchema.safeParse({ name, from: fromMode === 'sha' ? { sha: fromSha } : { branch: fromBranch } });
  if (Object.keys(fieldErrors).length > 0 || !parsed.success) return fieldState(CHECK_FIELDS, fieldErrors, values);

  const result = await apiSend('POST', `/api/v1/repositories/${repositoryId}/branches`, parsed.data, createBranchResponseSchema, timeout);
  if (!result.ok) {
    const { error } = result;
    const reason = errorReason(error);
    if (error.code === 'CONFLICT' && reason === 'branch_exists') {
      return fieldState(CHECK_FIELDS, { name: [`A branch named ${name} already exists, or an existing branch’s name conflicts with it (for example aico when creating aico/x).`] }, values, { reason });
    }
    if (error.code === 'CONFLICT' && reason === 'repository_updating') {
      revalidatePath(`/repositories/${repositoryId}`);
      return formState('Branches can’t be created while the repository is being checked or switched. Try again when it’s ready.', values);
    }
    if (reason === 'branches_unavailable') return formState('Branches can be managed for GitHub repositories only.', values);
    if (error.code === 'NOT_FOUND' && reason === 'branch_not_found') {
      return fieldState(
        CHECK_FIELDS,
        fromMode === 'sha' ? { fromSha: ['That commit no longer exists on GitHub.'] } : { fromBranch: [`The branch ${fromBranch} no longer exists on GitHub.`] },
        values,
        { reason },
      );
    }
    if (error.code === 'NOT_FOUND') return formState('This repository no longer exists, or it belongs to another organization.', values);
    if (error.code === 'VALIDATION_FAILED') return fieldState(CHECK_FIELDS, { name: [error.message] }, values);
    return sharedWriteError(error, values, 'the branch was created') ?? formState(error.message, values);
  }
  revalidatePath(`/repositories/${repositoryId}`);
  const from = fromMode === 'sha' ? `commit ${fromSha.slice(0, 7)}` : fromBranch;
  return { status: 'success', message: `Branch ${result.data.name} created from ${from}. Branches are listed alphabetically.`, announced: true };
}

/** PUT /repositories/:id/target-branch (§8.2) → 202, the repository switches. Each refusal revalidates the page. */
export async function setTargetBranchAction(_previous: ActionState, formData: FormData): Promise<ActionState> {
  if (!(formData instanceof FormData)) return formErrorState(BAD_SUBMISSION, {});
  const repositoryId = formText(formData, 'repositoryId');
  const branch = formText(formData, 'branch');
  if (!z.uuid().safeParse(repositoryId).success) return formState(BAD_SUBMISSION, {});
  const parsed = setTargetBranchBodySchema.safeParse({ branch });
  if (!parsed.success) return formState(branchNameMessage(branch) ?? 'Enter a valid branch name.', {});
  const result = await apiSend('PUT', `/api/v1/repositories/${repositoryId}/target-branch`, parsed.data, repositorySummarySchema, timeout);
  revalidatePath(`/repositories/${repositoryId}`);
  if (!result.ok) {
    const { error } = result;
    const reason = errorReason(error);
    if (error.code === 'CONFLICT') {
      switch (reason) {
        case 'target_branch_busy':
          return formState(
            'The target branch can’t change while an agent pull request is open or an engineering task is running: switching would move work that’s in progress. Try again when they finish. The page has been refreshed.',
            {},
          );
        case 'target_branch_unchanged':
          return formState(`${branch} is already the target branch. The page has been refreshed.`, {});
        case 'target_branch_protected':
          return formState(`${branch} is already protected on GitHub by rules AI Company didn’t set. AI Company won’t replace them. Choose another branch, or remove that protection on GitHub first.`, {});
        case 'repository_updating':
          return formState('The repository is being checked or switched right now. Try again when it’s ready. The page has been refreshed.', {});
        case 'link_failed':
          return formState('The repository hasn’t passed its check, so its target branch can’t change. Check it again or remove the link first. The page has been refreshed.', {});
        case 'branches_unavailable':
          return formState('Branches can be managed for GitHub repositories only.', {});
        default:
          break;
      }
    }
    if (error.code === 'NOT_FOUND' && reason === 'branch_not_found') return formState(`${branch} no longer exists on GitHub. The list has been refreshed.`, {});
    if (error.code === 'NOT_FOUND' && reason === 'branches_unavailable') return formState('Branches can be managed for GitHub repositories only.', {});
    if (error.code === 'NOT_FOUND') return formState('This repository no longer exists, or it belongs to another organization.', {});
    return sharedWriteError(error, {}, 'the target branch change was requested') ?? formState(error.message, {});
  }
  revalidatePath('/repositories');
  return { status: 'success', message: `Switching the target branch to ${branch}.`, announced: true };
}

function errorReason(error: ApiError): string | undefined {
  return errorDetails(error).reason;
}
