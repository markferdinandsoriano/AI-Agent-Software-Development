import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { apiSend } from '../api/client';
import { createProjectAction } from './projects';
import { BAD_SUBMISSION, idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('../api/client', () => ({ apiSend: vi.fn() }));

const id = '0190a000-0000-7000-8000-0000000000aa';

function form(fields: Record<string, string>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}
const valid = () => form({ name: 'Launch plan', brief: 'Build a launch plan for the spring release.' });
const failWith = (code: string, message = 'API says no', details?: unknown) =>
  vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status: 409, code, message, details } } as never);

beforeEach(() => {
  vi.mocked(apiSend).mockReset();
  vi.mocked(revalidatePath).mockReset();
  vi.mocked(redirect).mockReset();
});

describe('createProjectAction', () => {
  it('rejects non-FormData input', async () => {
    expect(await createProjectAction(idleState, {} as FormData)).toMatchObject({ status: 'error', message: BAD_SUBMISSION });
  });

  it('reports field errors from the shared schema without calling the API', async () => {
    const state = await createProjectAction(idleState, form({ name: '  ', brief: 'x'.repeat(20_001) }));
    expect(state).toMatchObject({
      status: 'error',
      fieldErrors: { name: ['Required'], brief: ['Must be at most 20000 characters'] },
      values: { name: '  ' },
    });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('creates the project, revalidates the list and redirects with a notice', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { id } } as never);
    await createProjectAction(idleState, valid());
    expect(apiSend).toHaveBeenCalledWith(
      'POST',
      '/api/v1/projects',
      { name: 'Launch plan', brief: 'Build a launch plan for the spring release.' },
      expect.anything(),
    );
    expect(revalidatePath).toHaveBeenCalledWith('/projects');
    expect(redirect).toHaveBeenCalledWith(`/projects/${id}?notice=project-created`);
  });

  it('explains a missing CEO with a link to register one, keeping the brief', async () => {
    failWith('NO_CEO_AGENT');
    const state = await createProjectAction(idleState, valid());
    expect(state).toMatchObject({
      status: 'error',
      message: 'No CEO agent can take this brief. Register a CEO agent, or re-enable one that is disabled or suspended, then submit again.',
      link: { href: '/organization/agents/new', label: 'Register agent' },
      values: { brief: 'Build a launch plan for the spring release.' },
    });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('explains the active-project limit', async () => {
    failWith('TOO_MANY_ACTIVE_PROJECTS', 'Too many', { limit: 5 });
    expect(await createProjectAction(idleState, valid())).toMatchObject({
      status: 'error',
      message: 'You already have 5 open projects (in progress, paused or cancelling). Finish or cancel one before starting another.',
    });
  });

  it('words a lost permission and an unreachable API', async () => {
    failWith('FORBIDDEN');
    expect(await createProjectAction(idleState, valid())).toMatchObject({
      message: 'Only owners and admins can create projects. Your role may have changed; reload the page.',
    });
    failWith('API_UNREACHABLE');
    expect(await createProjectAction(idleState, valid())).toMatchObject({ message: 'Can’t reach the API. Your brief is still here; try again.' });
    failWith('INTERNAL', 'Something broke');
    expect(await createProjectAction(idleState, valid())).toMatchObject({ message: 'Something broke' });
  });
});
