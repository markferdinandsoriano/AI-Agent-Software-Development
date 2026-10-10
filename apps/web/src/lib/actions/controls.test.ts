import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { apiSend } from '../api/client';
import { cancelProjectAction, pauseProjectAction, resumeProjectAction, retryTaskAction } from './controls';
import { idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('../api/client', () => ({ apiSend: vi.fn() }));

const projectId = '0190a000-0000-7000-8000-0000000000aa';
const taskId = '0190a000-0000-7000-8000-0000000000bb';
const agentId = '0190a000-0000-7000-8000-0000000000cc';

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const failWith = (code: string, details?: unknown, status = 409) =>
  vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status, code, message: 'API says no', details } } as never);
const retryForm = () => form({ projectId, taskId, agentId, agentName: 'Bea Analyst' });

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
  vi.mocked(revalidatePath).mockReset();
});

describe('project controls', () => {
  it('posts pause, resume and cancel with no body and revalidates the project, list and board', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    for (const [action, path] of [
      [pauseProjectAction, 'pause'],
      [resumeProjectAction, 'resume'],
      [cancelProjectAction, 'cancel'],
    ] as const) {
      const state = await action(idleState, form({ projectId }));
      expect(state).toMatchObject({ status: 'success', announced: true });
      expect(apiSend).toHaveBeenLastCalledWith('POST', `/api/v1/projects/${projectId}/${path}`, undefined, expect.anything());
    }
    expect(revalidatePath).toHaveBeenCalledWith(`/projects/${projectId}`);
    expect(revalidatePath).toHaveBeenCalledWith('/projects');
    expect(revalidatePath).toHaveBeenCalledWith('/tasks');
  });

  it('refuses a malformed project id without calling the API', async () => {
    expect(await pauseProjectAction(idleState, form({ projectId: '../x' }))).toMatchObject({ status: 'error' });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('words invalid transitions with the status and refreshes the page', async () => {
    failWith('CONFLICT', { reason: 'invalid_transition', status: 'cancelled' });
    expect(await pauseProjectAction(idleState, form({ projectId }))).toMatchObject({
      message: 'This project can’t be paused because it’s cancelled. The page has been refreshed.',
    });
    expect(revalidatePath).toHaveBeenCalledWith(`/projects/${projectId}`);
    failWith('CONFLICT', { reason: 'invalid_transition', status: 'completed' });
    expect(await resumeProjectAction(idleState, form({ projectId }))).toMatchObject({
      message: 'This project can’t be resumed because it’s completed. The page has been refreshed.',
    });
    failWith('CONFLICT', { reason: 'invalid_transition', status: 'failed' });
    expect(await cancelProjectAction(idleState, form({ projectId }))).toMatchObject({
      message: 'This project has already finished, so it can’t be cancelled. The page has been refreshed.',
    });
  });

  it('explains the organization limit and the open-project cap on resume', async () => {
    failWith('ORG_BUDGET_EXCEEDED', { reason: 'org_budget_exceeded' });
    expect(await resumeProjectAction(idleState, form({ projectId }))).toMatchObject({
      message: 'Can’t resume: the organization has reached its daily cost limit. It resets at 00:00 UTC, or the owner can raise it on Budget and Usage.',
      link: { href: '/budget', label: 'Open Budget and Usage' },
    });
    failWith('TOO_MANY_ACTIVE_PROJECTS', { reason: 'too_many_active_projects', limit: 5 });
    expect(await resumeProjectAction(idleState, form({ projectId }))).toMatchObject({
      message: 'Can’t resume: 5 projects are already open (in progress, paused or cancelling). Finish or cancel one first.',
    });
  });

  it('words role and reachability errors', async () => {
    failWith('FORBIDDEN', undefined, 403);
    expect(await pauseProjectAction(idleState, form({ projectId }))).toMatchObject({
      message: 'Only owners and admins can do this. Your role may have changed; reload the page.',
    });
    failWith('API_UNREACHABLE', undefined, 0);
    expect(await cancelProjectAction(idleState, form({ projectId }))).toMatchObject({ message: 'Can’t reach the API. Nothing was changed; try again.' });
  });
});

describe('retryTaskAction', () => {
  it('retries the task and revalidates', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    expect(await retryTaskAction(idleState, retryForm())).toMatchObject({ status: 'success', announced: true });
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/tasks/${taskId}/retry`, undefined, expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith(`/projects/${projectId}`);
  });

  it.each([
    ['TASK_NOT_RETRYABLE', { reason: 'status' }, 'This task can’t be retried now because its status changed. The page has been refreshed.'],
    ['TASK_NOT_RETRYABLE', { reason: 'blocked_reason' }, 'Tasks blocked for this reason can’t be retried.'],
    ['AGENT_UNAVAILABLE', { reason: 'agent_unavailable' }, 'Can’t retry: Bea Analyst is disabled, suspended or archived. Re-enable it, then try again.'],
    ['AGENT_BUDGET_EXCEEDED', { reason: 'agent_budget_exceeded' }, 'Can’t retry: Bea Analyst has reached its daily cost limit. It resets at 00:00 UTC, or raise the agent’s limit.'],
    ['ORG_BUDGET_EXCEEDED', { reason: 'org_budget_exceeded' }, 'Can’t retry: the organization has reached its daily cost limit. It resets at 00:00 UTC, or the owner can raise it on Budget and Usage.'],
    ['PROJECT_CANCELLED', { reason: 'project_cancelled' }, 'Can’t retry: this project was cancelled.'],
    [
      'TOO_MANY_ACTIVE_PROJECTS',
      { reason: 'too_many_active_projects', limit: 5 },
      'Can’t retry: retrying reopens this project, and 5 projects are already open (in progress, paused or cancelling). Finish or cancel one first.',
    ],
  ])('words %s', async (code, details, message) => {
    failWith(code, details);
    expect(await retryTaskAction(idleState, retryForm())).toMatchObject({ status: 'error', message });
  });

  it('words the Phase 5 retry refusals with the task’s role (§10.3)', async () => {
    const withRole = () => {
      const data = retryForm();
      data.set('taskRole', 'QA');
      return data;
    };
    failWith('TASK_NOT_RETRYABLE', { reason: 'not_engineering_task' });
    expect(await retryTaskAction(idleState, withRole())).toMatchObject({
      message: 'This task was delegated by the CEO before QA Engineer agents could run, so it can’t be retried. A new project can include this work.',
    });
    failWith('TASK_NOT_RETRYABLE', { reason: 'dependencies_not_done' });
    expect(await retryTaskAction(idleState, withRole())).toMatchObject({
      message: 'Can’t retry yet: a task it depends on hasn’t succeeded. Retry that task first; this one reopens when you do.',
    });
    failWith('AGENT_UNAVAILABLE', { reason: 'agent_unavailable', agentState: 'unassigned' });
    expect(await retryTaskAction(idleState, withRole())).toEqual({
      status: 'error',
      message: 'No QA Engineer agent can take this task: none is registered, or each one is disabled, suspended or archived. Register or enable one, then retry.',
      fieldErrors: {},
      values: {},
      link: { href: '/organization/agents/new', label: 'Register an agent' },
    });
  });

  it('links to the agent for agent refusals', async () => {
    failWith('AGENT_UNAVAILABLE', { reason: 'agent_unavailable' });
    expect(await retryTaskAction(idleState, retryForm())).toMatchObject({ link: { href: `/organization/agents/${agentId}`, label: 'Open Bea Analyst' } });
    failWith('AGENT_BUDGET_EXCEEDED', { reason: 'agent_budget_exceeded' });
    expect(await retryTaskAction(idleState, retryForm())).toMatchObject({ link: { href: `/organization/agents/${agentId}/edit`, label: 'Edit Bea Analyst' } });
  });

  it.each([
    ['archived', 'This agent is archived. Assign the work to another agent.', { href: '/organization', label: 'Open Organization' }],
    ['disabled', 'The assigned agent is disabled. Enable it first.', { href: `/organization/agents/${agentId}`, label: 'Open Bea Analyst' }],
    ['suspended', 'The assigned agent is suspended. Re-enable it first.', { href: `/organization/agents/${agentId}`, label: 'Open Bea Analyst' }],
    ['unassigned', 'No agent can take this task. Assign the work to an enabled agent.', { href: '/organization', label: 'Open Organization' }],
    [
      'something_new',
      'Can’t retry: Bea Analyst is disabled, suspended or archived. Re-enable it, then try again.',
      { href: `/organization/agents/${agentId}`, label: 'Open Bea Analyst' },
    ],
  ])('words an unavailable agent that is %s', async (agentState, message, link) => {
    failWith('AGENT_UNAVAILABLE', { reason: 'agent_unavailable', agentState });
    expect(await retryTaskAction(idleState, retryForm())).toEqual({ status: 'error', message, fieldErrors: {}, values: {}, link });
  });
});
