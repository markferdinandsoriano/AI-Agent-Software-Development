import { beforeEach, describe, expect, it, vi } from 'vitest';
import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import { apiGet, apiSend, apiSendNoContent } from '../api/client';
import {
  createAgentAction,
  createConfigVersionAction,
  archiveAgentAction,
  toggleAgentEnabledAction,
  updateAgentDetailsAction,
} from './agents';
import { BAD_SUBMISSION, idleState } from './state';

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({ redirect: vi.fn() }));
vi.mock('../api/client', () => ({ apiGet: vi.fn(), apiSend: vi.fn(), apiSendNoContent: vi.fn() }));

const id = '0190a000-0000-7000-8000-0000000000aa';
const config = {
  id: '0190a000-0000-7000-8000-000000000001',
  agentId: id,
  version: 3,
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'Be helpful.',
  capabilities: ['planning'],
  skills: [],
  maxTokensPerRun: null,
  createdAt: '2026-10-09T12:00:00.000Z',
  createdBy: { id, name: 'Ada' },
};

function configForm(overrides: Record<string, string> = {}) {
  const data = new FormData();
  const fields = { agentId: id, model: 'claude-sonnet-5-5', systemInstructions: 'Be helpful.', capabilities: 'planning', maxTokensPerRun: '', ...overrides };
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiSend).mockReset();
  vi.mocked(apiSendNoContent).mockReset();
  vi.mocked(revalidatePath).mockReset();
  vi.mocked(redirect).mockReset();
});

describe('agent actions', () => {
  it('rejects non-FormData input', async () => {
    const state = await createConfigVersionAction(idleState, {} as FormData);
    expect(state).toMatchObject({ status: 'error', message: BAD_SUBMISSION });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('asks for a listed model when the id is outside the catalog, without calling the API (Phase 7 ux §4.1)', async () => {
    const state = await createConfigVersionAction(idleState, configForm({ model: 'gpt-unknown' }));
    expect(state).toMatchObject({ status: 'error', fieldErrors: { model: ['Choose a model from the list.'] } });
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('derives the provider from the model and never sends a dollar limit', async () => {
    vi.mocked(apiGet).mockResolvedValue({ ok: true, data: { role: 'CEO', currentConfig: config } } as never);
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: config } as never);
    await createConfigVersionAction(idleState, configForm({ model: 'gpt-5.6-terra', dailyCostLimitUsd: '5' }));
    const body = vi.mocked(apiSend).mock.calls[0]?.[2] as Record<string, unknown>;
    expect(body).toMatchObject({ provider: 'openai', model: 'gpt-5.6-terra' });
    expect(body).not.toHaveProperty('dailyCostLimitUsd');
  });

  it('refuses Codex for a Backend agent before asking the API, and maps the API’s 422 to the model field (master decision Q-1)', async () => {
    vi.mocked(apiGet).mockResolvedValue({ ok: true, data: { role: 'BACKEND', currentConfig: config } } as never);
    const message = 'Backend Developer agents can’t work on Codex yet. Choose a Claude model.';
    expect(await createConfigVersionAction(idleState, configForm({ model: 'gpt-5.6-terra' }))).toMatchObject({ status: 'error', fieldErrors: { model: [message] } });
    expect(apiSend).not.toHaveBeenCalled();
    const data = configForm({ model: 'gpt-6-sol' });
    data.set('name', 'Front');
    data.set('role', 'FRONTEND');
    data.set('departmentId', '0190a000-0000-7000-8000-0000000000dd');
    expect(await createAgentAction(idleState, data)).toMatchObject({
      fieldErrors: { 'config.model': ['Frontend Developer agents can’t work on Codex yet. Choose a Claude model.'] },
      values: { model: 'gpt-6-sol', role: 'FRONTEND' },
    });
    expect(apiSend).not.toHaveBeenCalled();
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { status: 422, code: 'PROVIDER_ROLE_UNSUPPORTED', message: 'no', details: { provider: 'openai', role: 'QA' } } } as never);
    const qa = configForm({ model: 'gpt-6-sol' });
    qa.set('name', 'Quinn');
    qa.set('role', 'QA');
    qa.set('departmentId', '0190a000-0000-7000-8000-0000000000dd');
    expect(await createAgentAction(idleState, qa)).toMatchObject({ fieldErrors: { 'config.model': ['QA Engineer agents can’t work on Codex yet. Choose a Claude model.'] } });
  });

  it('does not create a version when nothing changed', async () => {
    vi.mocked(apiGet).mockResolvedValue({ ok: true, data: { role: 'CEO', currentConfig: config } } as never);
    const state = await createConfigVersionAction(idleState, configForm());
    expect(state).toMatchObject({ status: 'error', message: 'No changes to save. The configuration matches version 3.' });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('toggle rejects non-FormData input', async () => {
    const state = await toggleAgentEnabledAction(idleState, {} as FormData);
    expect(state).toMatchObject({ status: 'error', message: BAD_SUBMISSION });
  });

  it('creates an agent, revalidates and redirects to it with a notice', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: { id } } as never);
    const data = configForm();
    data.set('name', 'QA Bot');
    data.set('role', 'QA');
    data.set('departmentId', '0190a000-0000-7000-8000-0000000000dd');
    data.set('enabled', 'on');
    await createAgentAction(idleState, data);
    expect(apiSend).toHaveBeenCalledWith(
      'POST',
      '/api/v1/agents',
      expect.objectContaining({ name: 'QA Bot', role: 'QA', enabled: true, config: expect.objectContaining({ model: 'claude-sonnet-5-5' }) }),
      expect.anything(),
    );
    expect(revalidatePath).toHaveBeenCalledWith('/organization');
    expect(redirect).toHaveBeenCalledWith(`/organization/agents/${id}?notice=agent-created`);
  });

  it('returns the API error (with entered values) when creating fails', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: false, error: { code: 'CONFLICT', message: 'The organization already has a CEO.', status: 409 } } as never);
    const data = configForm();
    data.set('name', 'Boss');
    data.set('role', 'CEO');
    data.set('departmentId', '0190a000-0000-7000-8000-0000000000dd');
    const state = await createAgentAction(idleState, data);
    expect(state).toMatchObject({ status: 'error', message: 'The organization already has a CEO.', values: { name: 'Boss', role: 'CEO' } });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('creates a config version when the configuration changed', async () => {
    vi.mocked(apiGet).mockResolvedValue({ ok: true, data: { role: 'CEO', currentConfig: config } } as never);
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: config } as never);
    await createConfigVersionAction(idleState, configForm({ model: 'claude-opus-5-5' }));
    expect(apiSend).toHaveBeenCalledWith('POST', `/api/v1/agents/${id}/config-versions`, expect.objectContaining({ model: 'claude-opus-5-5' }), expect.anything());
    expect(revalidatePath).toHaveBeenCalledWith(`/organization/agents/${id}`);
    expect(revalidatePath).toHaveBeenCalledWith('/organization');
    expect(redirect).toHaveBeenCalledWith(`/organization/agents/${id}?notice=version-created`);
  });

  it('archives an agent and redirects, or returns the API error', async () => {
    vi.mocked(apiSendNoContent).mockResolvedValueOnce({ ok: true, data: null, sessionToken: null });
    const form = new FormData();
    form.set('agentId', id);
    await archiveAgentAction(idleState, form);
    expect(apiSendNoContent).toHaveBeenCalledWith('DELETE', `/api/v1/agents/${id}`);
    expect(revalidatePath).toHaveBeenCalledWith('/organization');
    expect(revalidatePath).toHaveBeenCalledWith(`/organization/agents/${id}`);
    expect(redirect).toHaveBeenCalledWith('/organization?notice=agent-archived');
    vi.mocked(redirect).mockReset();
    vi.mocked(apiSendNoContent).mockResolvedValueOnce({ ok: false, error: { code: 'NOT_FOUND', message: 'Agent not found', status: 404 } } as never);
    expect(await archiveAgentAction(idleState, form)).toMatchObject({ status: 'error', message: 'Agent not found' });
    expect(redirect).not.toHaveBeenCalled();
  });

  it('toggles the enabled flag to the submitted target state', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    const form = new FormData();
    form.set('agentId', id);
    form.set('enabled', 'false');
    expect(await toggleAgentEnabledAction(idleState, form)).toEqual({ status: 'success', message: 'Agent disabled.' });
    expect(apiSend).toHaveBeenCalledWith('PATCH', `/api/v1/agents/${id}`, { enabled: false }, expect.anything());
  });

  it('says the suspension was cleared when re-enabling a suspended agent', async () => {
    vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
    const form = new FormData();
    form.set('agentId', id);
    form.set('enabled', 'true');
    form.set('suspended', 'true');
    expect(await toggleAgentEnabledAction(idleState, form)).toEqual({ status: 'success', message: 'Agent re-enabled. Suspension cleared.' });
    expect(apiSend).toHaveBeenCalledWith('PATCH', `/api/v1/agents/${id}`, { enabled: true }, expect.anything());
  });

  describe('updateAgentDetailsAction', () => {
    const departmentId = '0190a000-0000-7000-8000-0000000000dd';
    const otherDepartmentId = '0190a000-0000-7000-8000-0000000000ee';
    function detailsForm(overrides: Record<string, string | null> = {}) {
      const data = new FormData();
      const fields: Record<string, string | null> = {
        agentId: id,
        name: 'Ada',
        departmentId,
        enabled: 'on',
        originalName: 'Ada',
        originalDepartmentId: departmentId,
        originalEnabled: 'true',
        ...overrides,
      };
      for (const [key, value] of Object.entries(fields)) if (value !== null) data.set(key, value);
      return data;
    }

    it('sends only the fields that differ from the originals', async () => {
      vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
      const state = await updateAgentDetailsAction(idleState, detailsForm({ name: 'Grace' }));
      expect(state).toEqual({ status: 'success', message: 'Agent details saved.' });
      expect(apiSend).toHaveBeenCalledWith('PATCH', `/api/v1/agents/${id}`, { name: 'Grace' }, expect.anything());
    });

    it('sends a department move and an enabled flip together, nothing else', async () => {
      vi.mocked(apiSend).mockResolvedValue({ ok: true, data: {} } as never);
      await updateAgentDetailsAction(idleState, detailsForm({ departmentId: otherDepartmentId, enabled: null }));
      expect(apiSend).toHaveBeenCalledWith(
        'PATCH',
        `/api/v1/agents/${id}`,
        { departmentId: otherDepartmentId, enabled: false },
        expect.anything(),
      );
    });

    it('does not call the API when nothing differs', async () => {
      const state = await updateAgentDetailsAction(idleState, detailsForm());
      expect(state).toMatchObject({ status: 'error', message: 'No changes to save.' });
      expect(apiSend).not.toHaveBeenCalled();
    });

    it('still validates changed fields', async () => {
      const state = await updateAgentDetailsAction(idleState, detailsForm({ name: '   ' }));
      expect(state).toMatchObject({ status: 'error' });
      expect(apiSend).not.toHaveBeenCalled();
    });
  });
});
