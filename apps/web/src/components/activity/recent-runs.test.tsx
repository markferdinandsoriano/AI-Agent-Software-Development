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
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  transport: 'fake',
  startedAt: '2026-10-10T09:00:00.000Z',
  finishedAt: '2026-10-10T09:00:42.000Z',
  inputTokens: 1800,
  outputTokens: 900,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  costUsd: '0.009000',
  costPartial: false,
  failureCategory: null,
  failureMessage: null,
  storageFailure: null,
  costUnknown: false,
  deferral: null,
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

describe('RecentRuns: deferred and refused runs (Phase 7 ux §4.4, §7.2, §7.3)', () => {
  it('names its scroll region apart from the page’s “Recent runs” section', () => {
    render(
      <section aria-labelledby="recent-heading">
        <h2 id="recent-heading">Recent runs</h2>
        <RecentRuns runs={[activity({})]} />
      </section>,
    );
    expect(screen.getAllByRole('region')).toHaveLength(2);
    expect(screen.getAllByRole('region', { name: 'Recent runs' })).toHaveLength(1);
    expect(screen.getByRole('region', { name: 'Recent runs' }).tagName).toBe('SECTION');
    expect(screen.getByRole('region', { name: 'Recent runs table' })).toHaveAttribute('tabindex', '0');
  });

  it('shows a deferred run as waiting, never failed, with “See usage” only for owners and admins', () => {
    const deferred = activity({
      status: 'deferred',
      failureCategory: 'provider_rate_limited',
      inputTokens: 0,
      outputTokens: 0,
      costUsd: null,
      deferral: { provider: 'openai', window: null, resetsAt: null },
    });
    const { rerender } = render(<RecentRuns runs={[deferred]} manage />);
    // The status cell carries the label (the e2e finds the run by this cell, not the filter's option of the same name).
    expect(screen.getByRole('cell', { name: 'Waiting for usage window' })).toBeInTheDocument();
    expect(screen.queryByText(/Why it failed/)).not.toBeInTheDocument();
    expect(screen.getByText(/^Why it stopped: an AI subscription’s usage limit was reached\. Nothing failed/)).toBeInTheDocument();
    expect(screen.getAllByText('No model call').length).toBeGreaterThan(0);
    expect(screen.getByRole('link', { name: 'See usage' })).toHaveAttribute('href', '/usage#subscriptions-heading');
    expect(screen.getByRole('link', { name: 'See usage' })).toHaveClass('inline-block', 'min-h-6');
    rerender(<RecentRuns runs={[deferred]} manage={false} />);
    expect(screen.queryByRole('link', { name: 'See usage' })).not.toBeInTheDocument();
  });

  it('reads an unreported cost as “Not reported” under the API-equivalent column', () => {
    render(<RecentRuns runs={[activity({ provider: 'openai', model: 'gpt-5.6-terra', costUsd: null })]} />);
    expect(screen.getByRole('columnheader', { name: 'API-equivalent cost' })).toBeInTheDocument();
    expect(screen.getByText('Not reported')).toBeInTheDocument();
  });

  it('explains a Codex refusal by name, saying retrying won’t help', () => {
    render(
      <RecentRuns
        runs={[activity({ status: 'failed', failureCategory: 'policy_violation', failureDetail: 'provider_unsupported_for_purpose', inputTokens: 0, outputTokens: 0, costUsd: null })]}
      />,
    );
    expect(screen.getByText(/^Why it failed: Codex agents can’t read or change code yet on this computer, so no model call was made and retrying won’t help\. Move Bea Analyst/)).toBeInTheDocument();
  });
});
