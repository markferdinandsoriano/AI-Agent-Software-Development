import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QualityGatePayload } from '@aico/shared';
import { approvePlanAction, rejectPlanAction } from '@/lib/actions/approvals';
import { QualityGateCard, QualityGateSummary } from './quality-gate-card';

vi.mock('@/lib/actions/approvals', () => ({ approvePlanAction: vi.fn(), rejectPlanAction: vi.fn() }));

let n = 0;
const id = () => `0190a000-0000-7000-8000-${(++n).toString(16).padStart(12, '0')}`;
const prId = id();
const projectId = id();
const taskId = id();
const defect = (title: string, overrides: Partial<QualityGatePayload['blockingDefects'][number]> = {}) => ({
  defectId: id(),
  source: 'security_review' as const,
  severity: 'high' as const,
  category: 'injection',
  title,
  path: 'src/db.ts',
  line: 42,
  ...overrides,
});

const payload = (overrides: Partial<QualityGatePayload> = {}): QualityGatePayload => ({
  taskId,
  taskTitle: 'Build the briefs API',
  taskKey: 'api',
  role: 'BACKEND',
  pullRequest: { id: prId, number: 7, headSha: 'a'.repeat(40), branch: 'task/api-1', externalUrl: null },
  targetBranch: 'main',
  rounds: 2,
  maxRounds: 2,
  stoppedBecause: 'rounds_exhausted',
  gates: [
    { gate: 'install', status: 'passed' },
    { gate: 'lint', status: 'skipped' },
    { gate: 'security_review', status: 'changes_requested' },
  ],
  blockingDefects: [defect('SQL built from <b>input</b>'), defect('Token in a log', { source: 'secrets', severity: 'critical', path: null, line: null })],
  blockingDefectCount: 2,
  ...overrides,
});

const base = {
  approvalId: id(),
  project: { id: projectId, name: 'Spring launch', status: 'active' as const },
  createdAt: '2026-10-10T09:00:00.000Z',
  nextApprovalId: null,
};

beforeEach(() => {
  vi.mocked(approvePlanAction).mockReset();
  vi.mocked(rejectPlanAction).mockReset();
});

describe('QualityGateCard (Phase 5 ux §7)', () => {
  it('on Approvals: names the task, the pull request, why it stopped, the gates, the defects and both choices', () => {
    const { container } = render(<QualityGateCard {...base} payload={payload()} manage placement="approvals" />);
    const card = screen.getByRole('article', { name: 'Quality gate for “Build the briefs API”' });
    expect(within(card).getByText('Quality gate', { selector: 'span' })).toBeInTheDocument();
    expect(within(card).getByRole('heading', { level: 3 })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Build the briefs API' })).toHaveAttribute('href', `/projects/${projectId}#task-${taskId}`);
    expect(within(card).getByRole('link', { name: 'Pull request #7 for “Build the briefs API”' })).toHaveAttribute('href', `/pull-requests/${prId}`);
    expect(card).toHaveTextContent('Backend Developer task');
    expect(card).toHaveTextContent('commit aaaaaaa');
    expect(card).toHaveTextContent(`(full SHA ${'a'.repeat(40)})`);
    expect(card).not.toHaveTextContent('did not run on this change');
    expect(card).toHaveTextContent('The fix rounds ran out. The Backend Developer agent used 2 of 2 fix rounds, and 2 blocking defects are still open.');
    const gates = within(card).getByRole('list', { name: 'Gate results' });
    expect(within(gates).getAllByRole('listitem').map((li) => li.textContent?.replace('·', ''))).toEqual(['Install: passed', 'Lint: skipped', 'Security review: changes requested']);
    const defects = within(card).getByRole('list', { name: 'Blocking defects' });
    expect(within(defects).getAllByRole('listitem')[0]).toHaveTextContent('HighSecurity reviewSQL built from <b>input</b>src/db.ts:42');
    expect(container.querySelector('b')).toBeNull();
    expect(within(defects).getByRole('link', { name: 'Token in a log' })).toHaveAttribute('href', expect.stringMatching(/^\/defects\//));
    expect(card).toHaveTextContent('The 2 listed defects are marked accepted with your reason. The task runs again and merges commit aaaaaaa with no new model call.');
    expect(card).not.toHaveTextContent('Accepted dependency advisories stay accepted');
    expect(within(card).getByRole('link', { name: 'Read the reviews on pull request #7' })).toHaveAttribute('href', `/pull-requests/${prId}#reviews-heading`);
    expect(within(card).getByRole('button', { name: 'Accept and merge pull request #7 for “Build the briefs API”…' })).toHaveTextContent('Accept and merge…');
    expect(within(card).getByRole('button', { name: 'Reject pull request #7 for “Build the briefs API”…' })).toHaveTextContent('Reject…');
  });

  it('lists at most 100 defects with “and N more”, and the audit sentence when an advisory is listed', () => {
    const many = Array.from({ length: 100 }, (_, i) => defect(`Finding ${i}`, i === 0 ? { source: 'audit', category: 'dependency' } : {}));
    render(<QualityGateCard {...base} payload={payload({ blockingDefects: many, blockingDefectCount: 140 })} manage={false} placement="approvals" />);
    expect(screen.getByRole('link', { name: 'and 40 more blocking defects of pull request #7' })).toHaveAttribute('href', `/defects?pullRequestId=${prId}&status=open`);
    expect(screen.getByText(/Accepted dependency advisories stay accepted for this repository\./)).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('An owner or admin can accept or reject this quality gate.')).toBeInTheDocument();
  });

  it('on the pull request page: an h2 decision heading, the PR as text, the defects in a closed disclosure', () => {
    render(<QualityGateCard {...base} payload={payload({ stoppedBecause: 'org_budget' })} project={{ ...base.project, status: 'paused' }} manage placement="pull-request" />);
    const heading = screen.getByRole('heading', { level: 2, name: 'Quality gate for “Build the briefs API”' });
    expect(heading).toHaveAttribute('id', 'decision-heading');
    expect(screen.queryByRole('link', { name: /Pull request #7/ })).not.toBeInTheDocument();
    expect(screen.getByText('Show the 2 blocking defects').closest('details')).not.toHaveAttribute('open');
    expect(screen.getByRole('note')).toHaveTextContent('This project is paused. If you accept, the merge waits until it’s resumed.');
    expect(screen.getByText(/before a fix round, so 2 blocking defects are still open\./)).toBeInTheDocument();
    expect(screen.queryByRole('link', { name: /Read the reviews/ })).not.toBeInTheDocument();
  });

  it('asks for a reason to accept and focuses the merge-state heading afterwards', async () => {
    vi.mocked(approvePlanAction).mockResolvedValue({ status: 'success', message: '', announced: true });
    render(
      <>
        <QualityGateCard {...base} payload={payload()} manage placement="pull-request" />
        <h2 id="merge-state-heading" tabIndex={-1}>
          Merge state
        </h2>
      </>,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Accept and merge pull request/ }));
    const dialog = screen.getByRole('dialog', { name: 'Accept 2 blocking defects and merge pull request #7?' });
    expect(dialog).toHaveTextContent('Each listed defect is marked accepted with your reason, and the change merges into main without another review.');
    const reason = within(dialog).getByLabelText(/^Reason/);
    expect(reason).toHaveFocus();
    await user.type(reason, 'Known risk, tracked.');
    await user.click(within(dialog).getByRole('button', { name: 'Accept and merge' }));
    const data = vi.mocked(approvePlanAction).mock.calls[0]![1] as FormData;
    expect(data.get('kind')).toBe('quality_gate');
    expect(data.get('pullRequestId')).toBe(prId);
    expect(data.get('reason')).toBe('Known risk, tracked.');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Merge state' })).toHaveFocus());
  });

  it('keeps the reason and focuses the alert when rejecting fails', async () => {
    vi.mocked(rejectPlanAction).mockResolvedValue({
      status: 'error',
      message: 'This quality gate was already decided, or its project was cancelled. The page has been refreshed.',
      fieldErrors: {},
      values: { reason: 'No.' },
    });
    render(<QualityGateCard {...base} payload={payload()} manage placement="approvals" />);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Reject pull request/ }));
    const dialog = screen.getByRole('dialog', { name: 'Reject pull request #7 for “Build the briefs API”?' });
    await user.type(within(dialog).getByLabelText(/^Reason/), 'No.');
    await user.click(within(dialog).getByRole('button', { name: 'Reject pull request' }));
    await waitFor(() => expect(within(dialog).getByRole('alert')).toHaveFocus());
    expect(within(dialog).getByLabelText(/^Reason/)).toHaveValue('No.');
  });
});

describe('QualityGateCard when time ran out before the reviews (R3)', () => {
  const unreviewed = (overrides: Partial<QualityGatePayload> = {}) =>
    payload({
      stoppedBecause: 'time_exhausted',
      rounds: 0,
      gates: [
        { gate: 'install', status: 'passed' },
        { gate: 'security_review', status: 'pending' },
        { gate: 'qa_review', status: 'pending' },
      ],
      ...overrides,
    });

  it('says the reviews did not run next to the defect sentence, in the card and the dialog', async () => {
    render(<QualityGateCard {...base} payload={unreviewed()} manage placement="approvals" />);
    const notice = 'The Security and QA reviews did not run on this change. Accepting merges it unreviewed.';
    expect(screen.getByText(/^Accept and merge$/).nextElementSibling).toHaveTextContent(`${notice} The 2 listed defects are marked accepted with your reason.`);
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Accept and merge pull request #7/ }));
    const dialog = screen.getByRole('dialog', { name: 'Accept 2 blocking defects and merge pull request #7?' });
    expect(dialog).toHaveTextContent(`${notice} Each listed defect is marked accepted with your reason`);
  });

  it('with no blocking defect: no “0 listed defects” sentence, a plain dialog title and hint', async () => {
    render(<QualityGateCard {...base} payload={unreviewed({ blockingDefects: [], blockingDefectCount: 0 })} manage placement="approvals" />);
    const card = screen.getByRole('article');
    expect(card).not.toHaveTextContent(/0 listed|0 blocking defects are/);
    expect(card).toHaveTextContent('Time ran out. Too little of the run’s time limit was left to review the change.');
    expect(card).toHaveTextContent('No blocking defects were recorded.');
    expect(screen.queryByRole('list', { name: 'Blocking defects' })).not.toBeInTheDocument();
    expect(screen.getByText(/^Accept and merge$/).nextElementSibling).toHaveTextContent(
      /^The Security and QA reviews did not run on this change\. Accepting merges it unreviewed\. The task runs again and merges commit aaaaaaa/,
    );
    const user = userEvent.setup();
    await user.click(screen.getByRole('button', { name: /^Accept and merge pull request #7/ }));
    const dialog = screen.getByRole('dialog', { name: 'Accept and merge pull request #7?' });
    expect(dialog).toHaveTextContent('The Security and QA reviews did not run on this change. Accepting merges it unreviewed. The change merges into main without another review.');
    expect(dialog).not.toHaveTextContent('Each listed defect');
    expect(dialog).toHaveTextContent('Owners and admins can read this on the Approvals page.');
  });

  it('on the pull request page with no blocking defect: no empty disclosure', () => {
    render(<QualityGateCard {...base} payload={unreviewed({ blockingDefects: [], blockingDefectCount: 0 })} manage placement="pull-request" />);
    expect(screen.queryByText(/Show the 0/)).not.toBeInTheDocument();
    expect(screen.getByText('No blocking defects were recorded.')).toBeInTheDocument();
  });
});

describe('QualityGateSummary (decided list, §7.5)', () => {
  it('appends the current status after each defect', () => {
    const p = payload();
    render(
      <QualityGateSummary
        payload={p}
        currentStatuses={[{ defectId: p.blockingDefects[0]!.defectId, status: 'accepted' }]}
        headingLevel="h4"
        placement="approvals"
      />,
    );
    expect(screen.getByRole('list', { name: 'Blocking defects' })).toHaveTextContent('SQL built from <b>input</b>src/db.ts:42· now accepted');
  });
});
