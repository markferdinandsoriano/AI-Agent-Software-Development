import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiSend, apiSendNoContent } from '../api/client';
import type { ApiError } from '../api/request';
import {
  connectGitHubAction,
  createBranchAction,
  disconnectGitHubAction,
  linkRepositoryAction,
  removeLinkAction,
  retryLinkAction,
  setTargetBranchAction,
  verifyGitHubAction,
} from './github';
import { idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('../api/client', () => ({ apiSend: vi.fn(), apiSendNoContent: vi.fn() }));

const TOKEN = `github_pat_${'a1B2'.repeat(10)}`;
const PROJECT = '01900000-0000-7000-8000-000000000001';
const REPOSITORY = '01900000-0000-7000-8000-000000000002';
const connected = {
  connected: true,
  ownerLogin: 'acme',
  ownerType: 'Organization',
  status: 'active',
  statusDetail: null,
  verifiedAt: '2026-10-11T00:00:00.000Z',
  tokenLast4: 'a1B2',
  tokenExpiresAt: null,
};

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const fail = (error: Partial<ApiError> & { code: ApiError['code'] }) => ({ ok: false, error: { status: 409, message: 'API message', ...error } }) as never;

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
  vi.mocked(apiSendNoContent).mockReset();
  vi.mocked(revalidatePath).mockReset();
  vi.mocked(redirect).mockReset();
});

describe('connectGitHubAction (ux §7.1, §14.1)', () => {
  it('connects with a 30 s timeout, revalidates and announces the login; the token is never in the state', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: connected } as never);
    const state = await connectGitHubAction(idleState, form({ mode: 'connect', owner: ' acme ', token: TOKEN }));
    expect(state).toEqual({ status: 'success', message: 'GitHub connected: acme.', announced: true });
    expect(apiSend).toHaveBeenCalledWith('PUT', '/api/v1/github/connection', { owner: 'acme', token: TOKEN }, expect.anything(), { timeoutMs: 30_000 });
    expect(revalidatePath).toHaveBeenCalledWith('/settings/integrations');
    expect(revalidatePath).toHaveBeenCalledWith('/repositories');
  });

  it('says the token was replaced with its last 4', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: connected } as never);
    expect(await connectGitHubAction(idleState, form({ mode: 'replace', owner: 'acme', token: TOKEN }))).toMatchObject({ message: 'GitHub token replaced. It ends in a1B2.' });
  });

  it('validates owner and token before any call, never echoing the token', async () => {
    const state = await connectGitHubAction(idleState, form({ owner: '', token: `ghp_${'a'.repeat(36)}` }));
    expect(state).toMatchObject({ status: 'error', fieldErrors: { owner: ['Required.'], token: ['Use a fine-grained personal access token. It starts with github_pat_.'] } });
    expect(JSON.stringify(state)).not.toContain('ghp_');
    expect(await connectGitHubAction(idleState, form({ owner: '-acme', token: 'nope' }))).toMatchObject({
      fieldErrors: {
        owner: ['Enter a GitHub user or organization name: letters, numbers and single hyphens, up to 39 characters.'],
        token: ['This doesn’t look like a fine-grained token. Copy the whole token from GitHub; it starts with github_pat_.'],
      },
    });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('places each API refusal on its field or the form, keeping the owner and never the token (AC-48)', async () => {
    const cases: [Parameters<typeof fail>[0], Record<string, unknown>][] = [
      [{ code: 'GITHUB_TOKEN_REJECTED' }, { fieldErrors: { token: [expect.stringContaining('GitHub didn’t accept this token')] } }],
      [{ code: 'GITHUB_OWNER_INVALID', details: { reason: 'not_found' } }, { fieldErrors: { owner: ['GitHub has no user or organization named “acme”.'] } }],
      [{ code: 'GITHUB_OWNER_INVALID', details: { reason: 'not_token_user' } }, { fieldErrors: { owner: [expect.stringContaining('is a personal account')] } }],
      [{ code: 'GITHUB_PERMISSION_MISSING', details: { permission: 'administration' } }, { fieldErrors: { token: [expect.stringContaining('the Administration permission')] } }],
      [{ code: 'CONFLICT', details: { reason: 'github_owner_change_blocked' } }, { fieldErrors: { owner: [expect.stringContaining('under beta, so the GitHub owner can’t change')] } }],
      [{ code: 'RATE_LIMITED', details: { reason: 'github_connect_limit', retryAfterSeconds: 1200 } }, { message: expect.stringContaining('Try again in 20 minutes. Nothing was saved.') }],
      [{ code: 'RATE_LIMITED', details: { reason: 'github_rate_limited', retryAfterSeconds: 30 } }, { message: 'GitHub asked to slow down. Try again in 30 seconds. Nothing was saved.' }],
      [{ code: 'SERVICE_UNAVAILABLE', details: { reason: 'credentials_key_missing' } }, { message: expect.stringContaining('INTEGRATION_CREDENTIALS_KEY') }],
      [{ code: 'SERVICE_UNAVAILABLE', details: { reason: 'github_unavailable' } }, { message: 'GitHub didn’t respond. Nothing was saved; try again.' }],
      [{ code: 'API_TIMEOUT' }, { message: expect.stringContaining('we don’t know whether the connection was saved'), reload: true }],
      [{ code: 'API_UNREACHABLE' }, { message: 'Can’t reach the API. Nothing was saved. Paste the token again and retry.' }],
      [{ code: 'FORBIDDEN' }, { message: expect.stringContaining('Only owners and admins can manage the GitHub connection') }],
    ];
    for (const [error, expected] of cases) {
      vi.mocked(apiSend).mockResolvedValueOnce(fail(error));
      const state = await connectGitHubAction(idleState, form({ owner: 'acme', token: TOKEN, currentOwner: 'beta' }));
      expect(state, error.code).toMatchObject({ status: 'error', values: { owner: 'acme' }, ...expected });
      expect(JSON.stringify(state)).not.toContain(TOKEN.slice(12, 20));
    }
  });
});

describe('verify and disconnect (ux §7.2, §8.6)', () => {
  it('announces the check result', async () => {
    vi.mocked(apiSend).mockResolvedValueOnce({ ok: true, data: connected } as never);
    expect(await verifyGitHubAction(idleState, form({}))).toEqual({ status: 'success', message: 'GitHub connection checked: working.', announced: true });
    vi.mocked(apiSend).mockResolvedValueOnce({ ok: true, data: { ...connected, status: 'invalid', statusDetail: 'permission_missing:statuses' } } as never);
    expect(await verifyGitHubAction(idleState, form({}))).toMatchObject({ message: 'GitHub connection checked: not working, the token lacks the Commit statuses permission.' });
    expect(apiSend).toHaveBeenCalledWith('POST', '/api/v1/github/connection/verify', undefined, expect.anything(), { timeoutMs: 30_000 });
  });

  it('says a removed connection was refreshed (stale 404)', async () => {
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'NOT_FOUND', status: 404 }));
    expect(await verifyGitHubAction(idleState, form({}))).toMatchObject({ status: 'error', reason: 'stale', message: expect.stringContaining('already removed') });
    expect(revalidatePath).toHaveBeenCalledWith('/settings/integrations');
  });

  it('disconnects, and treats an already removed connection as done', async () => {
    vi.mocked(apiSendNoContent).mockResolvedValueOnce({ ok: true, data: null, sessionToken: null });
    expect(await disconnectGitHubAction(idleState, form({}))).toMatchObject({ status: 'success', message: 'GitHub disconnected.' });
    vi.mocked(apiSendNoContent).mockResolvedValueOnce(fail({ code: 'NOT_FOUND', status: 404 }));
    expect(await disconnectGitHubAction(idleState, form({}))).toMatchObject({ status: 'success', message: expect.stringContaining('already disconnected') });
  });
});

describe('linkRepositoryAction (ux §4.5, §4.6)', () => {
  const base = { projectId: PROJECT, projectName: 'Shop', githubRepositoryId: '42', fullName: 'acme/shop', defaultBranch: 'main', ownerLogin: 'acme' };

  it('creates the proposed branch from the default branch and returns the repository id', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { id: REPOSITORY } } as never);
    const state = await linkRepositoryAction(idleState, form({ ...base, targetMode: 'create', newBranchName: 'aico/shop' }));
    expect(state).toEqual({ status: 'success', message: 'acme/shop linked to “Shop”. Checking it now.', data: { repositoryId: REPOSITORY }, announced: true });
    expect(apiSend).toHaveBeenCalledWith(
      'POST',
      `/api/v1/projects/${PROJECT}/repository/link`,
      { githubRepositoryId: '42', targetBranch: { create: { name: 'aico/shop', from: 'main' } } },
      expect.anything(),
      { timeoutMs: 30_000 },
    );
    expect(revalidatePath).toHaveBeenCalledWith(`/projects/${PROJECT}`);
  });

  it('validates choices with the shared rules before calling', async () => {
    const state = await linkRepositoryAction(idleState, form({ targetMode: 'create', newBranchName: 'task/x' }));
    expect(state).toMatchObject({
      fieldErrors: { projectId: ['Choose a project.'], githubRepositoryId: ['Choose a repository.'], newBranchName: ['task/ is reserved for agents’ branches. Choose another name.'] },
    });
    expect(await linkRepositoryAction(idleState, form({ ...base, targetMode: 'existing', existingBranch: '' }))).toMatchObject({ fieldErrors: { existingBranch: ['Choose a branch.'] } });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('puts each conflict on its field with the reason, so the dialog can recover', async () => {
    const cases: [string, Record<string, unknown>][] = [
      ['branch_exists', { newBranchName: ['A branch named aico/shop already exists in acme/shop, or an existing branch’s name conflicts with it (for example aico when creating aico/x).'] }],
      ['repository_already_linked', { githubRepositoryId: ['acme/shop is already linked to another project in this organization.'] }],
      ['project_coding_started', { projectId: [expect.stringContaining('Engineering work on “Shop” has started')] }],
      ['project_repository_exists', { projectId: ['“Shop” already has a repository. The project list has been refreshed.'] }],
    ];
    for (const [reason, fieldErrors] of cases) {
      vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'CONFLICT', details: { reason } }));
      expect(await linkRepositoryAction(idleState, form({ ...base, targetMode: 'create', newBranchName: 'aico/shop' })), reason).toMatchObject({ status: 'error', reason, fieldErrors });
    }
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'CONFLICT', details: { reason: 'target_branch_protected' } }));
    expect(await linkRepositoryAction(idleState, form({ ...base, targetMode: 'existing', existingBranch: 'release' }))).toMatchObject({
      fieldErrors: { existingBranch: [expect.stringContaining('release is already protected on GitHub by rules AI Company didn’t set')] },
    });
  });

  it('says a timed-out link has an unknown outcome and offers Reload', async () => {
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'API_TIMEOUT', status: 0 }));
    expect(await linkRepositoryAction(idleState, form({ ...base, targetMode: 'create', newBranchName: 'aico/shop' }))).toMatchObject({
      message: 'GitHub didn’t answer in time, so we don’t know whether the repository was linked or the branch created. Reload the page to see the current state.',
      reload: true,
    });
  });

  it('words a missing or broken connection with a link to Integrations', async () => {
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'GITHUB_CONNECTION_INVALID', details: { statusDetail: 'token_rejected' } }));
    expect(await linkRepositoryAction(idleState, form({ ...base, targetMode: 'create', newBranchName: 'aico/shop' }))).toMatchObject({
      message: 'The GitHub connection isn’t working: GitHub rejected the token. Fix it in Settings → Integrations.',
      link: { href: '/settings/integrations', label: 'Settings → Integrations' },
      reason: 'connection',
    });
  });
});

describe('branches, target branch, check again and remove link (ux §8, §6.2.4)', () => {
  it('creates a branch from a branch or a commit', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { name: 'feature/x', sha: 'a'.repeat(40) } } as never);
    expect(await createBranchAction(idleState, form({ repositoryId: REPOSITORY, name: 'feature/x', fromMode: 'branch', fromBranch: 'aico/shop' }))).toMatchObject({
      message: 'Branch feature/x created from aico/shop. Branches are listed alphabetically.',
    });
    await createBranchAction(idleState, form({ repositoryId: REPOSITORY, name: 'feature/y', fromMode: 'sha', fromSha: 'b'.repeat(40) }));
    expect(apiSend).toHaveBeenLastCalledWith('POST', `/api/v1/repositories/${REPOSITORY}/branches`, { name: 'feature/y', from: { sha: 'b'.repeat(40) } }, expect.anything(), { timeoutMs: 30_000 });
    expect(revalidatePath).toHaveBeenCalledWith(`/repositories/${REPOSITORY}`);
  });

  it('validates the branch name and SHA, and words branch_exists and a missing source', async () => {
    expect(await createBranchAction(idleState, form({ repositoryId: REPOSITORY, name: 'a..b', fromMode: 'sha', fromSha: 'xyz' }))).toMatchObject({
      fieldErrors: { name: ['Can’t contain two dots in a row.'], fromSha: ['Enter all 40 characters of the commit SHA (0–9, a–f).'] },
    });
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'CONFLICT', details: { reason: 'branch_exists' } }));
    expect(await createBranchAction(idleState, form({ repositoryId: REPOSITORY, name: 'aico/x', fromMode: 'branch', fromBranch: 'main' }))).toMatchObject({
      fieldErrors: { name: [expect.stringContaining('A branch named aico/x already exists, or an existing branch’s name conflicts with it')] },
    });
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'NOT_FOUND', status: 404, details: { reason: 'branch_not_found' } }));
    expect(await createBranchAction(idleState, form({ repositoryId: REPOSITORY, name: 'aico/x', fromMode: 'branch', fromBranch: 'gone' }))).toMatchObject({
      fieldErrors: { fromBranch: ['The branch gone no longer exists on GitHub.'] },
    });
  });

  it('requests a target change and words each refusal, revalidating the page', async () => {
    vi.mocked(apiSend).mockResolvedValueOnce({ ok: true, data: { id: REPOSITORY } } as never);
    expect(await setTargetBranchAction(idleState, form({ repositoryId: REPOSITORY, branch: 'feature/x' }))).toMatchObject({ message: 'Switching the target branch to feature/x.' });
    expect(apiSend).toHaveBeenLastCalledWith('PUT', `/api/v1/repositories/${REPOSITORY}/target-branch`, { branch: 'feature/x' }, expect.anything(), { timeoutMs: 30_000 });
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'CONFLICT', details: { reason: 'target_branch_busy', blockedReason: 'open_pull_request' } }));
    expect(await setTargetBranchAction(idleState, form({ repositoryId: REPOSITORY, branch: 'feature/x' }))).toMatchObject({ message: expect.stringContaining('can’t change while an agent pull request is open') });
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'CONFLICT', details: { reason: 'target_branch_unchanged' } }));
    expect(await setTargetBranchAction(idleState, form({ repositoryId: REPOSITORY, branch: 'main' }))).toMatchObject({ message: 'main is already the target branch. The page has been refreshed.' });
    expect(revalidatePath).toHaveBeenCalledTimes(4);
  });

  it('checks a failed link again, and explains one that passed meanwhile', async () => {
    vi.mocked(apiSend).mockResolvedValueOnce({ ok: true, data: { id: REPOSITORY } } as never);
    expect(await retryLinkAction(idleState, form({ repositoryId: REPOSITORY, name: 'shop' }))).toMatchObject({ message: 'Checking shop again.' });
    vi.mocked(apiSend).mockResolvedValueOnce(fail({ code: 'CONFLICT', details: { reason: 'repository_not_failed' } }));
    expect(await retryLinkAction(idleState, form({ repositoryId: REPOSITORY, name: 'shop' }))).toMatchObject({ message: expect.stringContaining('isn’t failing any more') });
  });

  it('removes a failed link and navigates with a notice, or explains why it stays', async () => {
    vi.mocked(apiSendNoContent).mockResolvedValueOnce({ ok: true, data: null, sessionToken: null });
    await removeLinkAction(idleState, form({ projectId: PROJECT, repositoryId: REPOSITORY }));
    expect(apiSendNoContent).toHaveBeenCalledWith('DELETE', `/api/v1/projects/${PROJECT}/repository/link`);
    expect(redirect).toHaveBeenCalledWith('/repositories?notice=link-removed');
    vi.mocked(apiSendNoContent).mockResolvedValueOnce(fail({ code: 'CONFLICT', details: { reason: 'repository_in_use' } }));
    expect(await removeLinkAction(idleState, form({ projectId: PROJECT, repositoryId: REPOSITORY }))).toMatchObject({
      message: 'This repository already has pull requests, defects or releases, so the link stays. Fix the repository and choose Check again.',
    });
  });
});
