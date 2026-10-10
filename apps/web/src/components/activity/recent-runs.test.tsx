import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ActivityRun } from '@aico/shared';
import { ba, uuid } from '../../../test/project-fixtures';
import { RecentRuns } from './recent-runs';

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

const activity = (overrides: Partial<ActivityRun> = {}): ActivityRun => ({
  id: uuid(),
  projectId: uuid(),
  projectName: 'Spring launch',
  taskId: uuid(),
  taskTitle: 'Specify requirements',
  agent: ba,
  attempt: 1,
  maxAttempts: 3,
  status: 'succeeded',
  model: 'claude-haiku-5-5',
  transport: 'fake',
  startedAt: '2026-10-10T09:00:00.000Z',
  finishedAt: '2026-10-10T09:00:42.000Z',
  inputTokens: 1800,
  outputTokens: 900,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: '0.009000',
  failureCategory: null,
  failureMessage: null,
  storageFailure: null,
  costUnknown: false,
  failureDetail: null,
  guardrailReasons: [],
  runTimeoutSeconds: null,
  failedStep: null,
  purpose: 'task',
  parentRunId: null,
  round: 0,
  qualityGateApprovalId: null,
  createdAt: '2026-10-10T09:00:00.000Z',
  ...overrides,
});

describe('RecentRuns', () => {
  it('expands a run into a group labelled by its button, with events oldest first', async () => {
    const run = activity();
    fetchMock.mockResolvedValue(
      Response.json({
        runId: run.id,
        truncated: false,
        items: [
          { id: uuid(), type: 'run.started', payload: { attempt: 1 }, createdAt: '2026-10-10T09:00:00.000Z' },
          { id: uuid(), type: 'output.rejected', payload: { issueCount: 3 }, createdAt: '2026-10-10T09:00:03.000Z' },
        ],
      }),
    );
    render(<RecentRuns runs={[run]} />);
    const button = screen.getByRole('button', { name: 'Events for the run started Oct 10, 2026, 9:00 AM UTC' });
    await userEvent.setup().click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    const group = screen.getByRole('group', { name: 'Events for the run started Oct 10, 2026, 9:00 AM UTC' });
    expect(screen.queryByRole('region', { name: /^Events for/ })).not.toBeInTheDocument();
    expect(await within(group).findByText('Run started (attempt 1).')).toBeInTheDocument();
    expect(within(group).getByText('Output didn’t match the required format (3 problems).')).toBeInTheDocument();
  });

  it('announces a failed load through a status that was there before the failure', async () => {
    let fail: (reason: unknown) => void = () => {};
    fetchMock.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    render(<RecentRuns runs={[activity()]} />);
    await userEvent.setup().click(screen.getByRole('button', { name: /^Events for/ }));
    const status = within(screen.getByRole('group')).getByRole('status');
    expect(status).toHaveTextContent('');
    fail(new TypeError('offline'));
    expect(await within(status).findByText('Couldn’t load the events for this run.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });

  it('explains a run stopped by a cancel, with the unknown cost', () => {
    render(<RecentRuns runs={[activity({ status: 'cancelled', failureCategory: 'cancelled_by_owner', costUnknown: true })]} />);
    expect(screen.getByText(/One call was stopped mid-way; its cost isn’t known and isn’t included\.$/)).toBeInTheDocument();
  });
});
