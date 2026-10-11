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
  failureReason: null,
  failurePermission: null,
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

describe('RecentRuns: review runs (Phase 5 ux §13.1)', () => {
  it('labels a review run with its round and links its coding run, and explains a run waiting for a decision', () => {
    const coding = activity({ status: 'needs_input', qualityGateApprovalId: '0190a000-0000-7000-8000-0000000000dd', agent: { ...ba, name: 'Bo Backend' } });
    const reviewRun = activity({ purpose: 'security_review', parentRunId: coding.id, round: 1, agent: { ...ba, name: 'Sam Security' } });
    render(<RecentRuns runs={[reviewRun, coding]} manage />);
    expect(screen.getByText('Security review · round 1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Bo Backend’s run' })).toHaveAttribute('href', `#run-${coding.id}-toggle`);
    expect(screen.getByText('Waiting for decision')).toBeInTheDocument();
    expect(screen.getByText(/The run stopped with blocking defects for an owner or admin to decide\. It made no further model calls\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Review the decision' })).toHaveAttribute('href', '/approvals#approval-0190a000-0000-7000-8000-0000000000dd');
  });
});

describe('RecentRuns: release runs (Phase 6 ux §13.1)', () => {
  it('labels the release run, says it made no model call, and labels nested release reviews with their candidate', () => {
    const lead = { id: uuid(), name: 'Eli Lead', role: 'ENGINEERING_LEAD' as const, archived: false, enabled: true, suspended: false };
    const release = activity({ taskTitle: 'Release the project', agent: lead, inputTokens: 0, outputTokens: 0, costUsd: '0.000000' });
    const review = activity({ taskTitle: 'Release the project', purpose: 'release_qa_verification', round: 2, parentRunId: release.id });
    render(<RecentRuns runs={[release, review]} />);
    expect(screen.getByText('Release')).toBeInTheDocument();
    expect(screen.getAllByText('No model call').length).toBeGreaterThan(0);
    expect(screen.getByText('Release QA verification · candidate 2')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '(the release run)' })).toHaveAttribute('href', `#run-${release.id}-toggle`);
  });
});
