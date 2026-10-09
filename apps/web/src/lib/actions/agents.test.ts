import { beforeEach, describe, expect, it, vi } from 'vitest';
import { apiGet, apiSend } from '../api/client';
import { createConfigVersionAction, toggleAgentEnabledAction } from './agents';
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
  maxTokensPerRun: null,
  dailyCostLimitUsd: null,
  createdAt: '2026-10-09T12:00:00.000Z',
  createdBy: { id, name: 'Ada' },
};

function configForm(overrides: Record<string, string> = {}) {
  const data = new FormData();
  const fields = { agentId: id, model: 'claude-sonnet-5-5', systemInstructions: 'Be helpful.', capabilities: 'planning', maxTokensPerRun: '', dailyCostLimitUsd: '', ...overrides };
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.mocked(apiGet).mockReset();
  vi.mocked(apiSend).mockReset();
});

describe('agent actions', () => {
  it('rejects non-FormData input', async () => {
    const state = await createConfigVersionAction(idleState, {} as FormData);
    expect(state).toMatchObject({ status: 'error', message: BAD_SUBMISSION });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('reports a field error for an invalid daily limit without calling the API', async () => {
    const state = await createConfigVersionAction(idleState, configForm({ dailyCostLimitUsd: '10.123' }));
    expect(state).toMatchObject({ status: 'error', fieldErrors: { dailyCostLimitUsd: ['Enter an amount like 25 or 25.50'] } });
    expect(apiGet).not.toHaveBeenCalled();
  });

  it('does not create a version when nothing changed', async () => {
    vi.mocked(apiGet).mockResolvedValue({ ok: true, data: { currentConfig: config } } as never);
    const state = await createConfigVersionAction(idleState, configForm());
    expect(state).toMatchObject({ status: 'error', message: 'No changes to save. The configuration matches version 3.' });
    expect(apiSend).not.toHaveBeenCalled();
  });

  it('toggle rejects non-FormData input', async () => {
    const state = await toggleAgentEnabledAction(idleState, {} as FormData);
    expect(state).toMatchObject({ status: 'error', message: BAD_SUBMISSION });
  });
});
