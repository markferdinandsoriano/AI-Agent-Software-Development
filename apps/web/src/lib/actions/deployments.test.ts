import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { apiSend } from '../api/client';
import { cancelDeploymentAction, createReleaseAction, requestDeploymentAction } from './deployments';
import { idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../api/client', () => ({ apiSend: vi.fn() }));

const environmentId = '0190a000-0000-7000-8000-0000000000aa';
const projectId = '0190a000-0000-7000-8000-0000000000bb';
const releaseId = '0190a000-0000-7000-8000-0000000000cc';
const deploymentId = '0190a000-0000-7000-8000-0000000000dd';

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const ok = (data: object) => vi.mocked(apiSend).mockResolvedValue({ ok: true, data, sessionToken: null } as never);
const failWith = (code: string, details?: unknown, status = 409) =>
  vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status, code, message: 'API says no', details } } as never);

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
  vi.mocked(revalidatePath).mockReset();
});

describe('requestDeploymentAction', () => {
  const base = { environmentId, projectId, environment: 'production', approverRole: 'ADMIN', tag: 'v0.1.0-rc.1' };

  it('requests a deploy by environment id and revalidates the delivery pages', async () => {
    ok({ id: deploymentId, status: 'awaiting_approval', action: 'deploy', environmentId });
    const result = await requestDeploymentAction(idleState, form({ ...base, action: 'deploy', releaseId, reason: ' Ship it ' }));
    expect(result).toMatchObject({ status: 'success', message: 'Deploy requested: waiting for approval.', data: { status: 'awaiting_approval', environmentId } });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/environments/${environmentId}/deployments`, { action: 'deploy', releaseId, reason: 'Ship it' }, expect.anything());
    for (const path of ['/environments', `/environments/${environmentId}`, '/releases', `/releases/${releaseId}`, `/projects/${projectId}`, '/approvals', '/']) {
      expect(revalidatePath).toHaveBeenCalledWith(path);
    }
  });

  it('makes a project’s first deploy by environment name', async () => {
    ok({ id: deploymentId, status: 'queued', action: 'deploy', environmentId });
    await requestDeploymentAction(idleState, form({ projectId, environmentName: 'staging', environment: 'staging', approverRole: 'ADMIN', action: 'deploy', releaseId }));
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/projects/${projectId}/environments/staging/deployments`, { action: 'deploy', releaseId }, expect.anything());
  });

  it('requires a reason for a production deploy before calling the API, and a release for any deploy', async () => {
    const noReason = await requestDeploymentAction(idleState, form({ ...base, action: 'deploy', releaseId, reason: '  ' }));
    expect(noReason.status === 'error' && noReason.fieldErrors.reason).toEqual(['Required for production deploys.']);
    const noRelease = await requestDeploymentAction(idleState, form({ ...base, action: 'deploy', reason: 'x' }));
    expect(noRelease.status === 'error' && noRelease.fieldErrors.releaseId).toEqual(['Choose a release.']);
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('sends a rollback without a release, and maps refusals to the §16 copy with the values kept', async () => {
    failWith('ENVIRONMENT_CAPACITY', { reason: 'capacity', max: 6 });
    const result = await requestDeploymentAction(idleState, form({ ...base, action: 'start', reason: 'back' }));
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/environments/${environmentId}/deployments`, { action: 'start', reason: 'back' }, expect.anything());
    expect(result).toMatchObject({ status: 'error', message: expect.stringContaining('No free environment slot'), values: expect.objectContaining({ reason: 'back' }) });
    expect(revalidatePath).toHaveBeenCalledWith(`/environments/${environmentId}`);
  });

  it('refuses a tampered action', async () => {
    const result = await requestDeploymentAction(idleState, form({ ...base, action: 'explode' }));
    expect(result.status).toBe('error');
    expect(apiSend).not.toHaveBeenCalled();
  });
});

describe('cancelDeploymentAction', () => {
  it('cancels and revalidates; a running deployment is refused with its copy', async () => {
    ok({ id: deploymentId, status: 'cancelled' });
    expect(await cancelDeploymentAction(idleState, form({ deploymentId, environmentId, projectId }))).toMatchObject({ status: 'success', message: 'Request cancelled.' });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/deployments/${deploymentId}/cancel`, undefined, expect.anything());
    failWith('CONFLICT', { reason: 'deployment_running' });
    expect(await cancelDeploymentAction(idleState, form({ deploymentId, environmentId, projectId }))).toMatchObject({
      status: 'error',
      message: 'It already started, so it can’t be cancelled. The page has been refreshed.',
    });
  });
});

describe('createReleaseAction', () => {
  it('creates the release task and returns its id', async () => {
    ok({ taskId: releaseId });
    expect(await createReleaseAction(idleState, form({ projectId }))).toMatchObject({ status: 'success', data: { taskId: releaseId } });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/projects/${projectId}/releases`, undefined, expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith(`/projects/${projectId}`);
  });

  it('maps refusals', async () => {
    failWith('RELEASE_POLICY_DISABLED');
    expect(await createReleaseAction(idleState, form({ projectId, owner: '1' }))).toMatchObject({ link: { href: '/settings/release' } });
  });
});
