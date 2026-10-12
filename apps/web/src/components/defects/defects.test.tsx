import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Defect, DefectDetail } from '@aico/shared';
import { resolveDefectAction } from '@/lib/actions/defects';
import { uuid } from '../../../test/project-fixtures';
import { DefectCounts } from './defect-counts';
import { DefectAbout, DefectResolution, DefectText, StatusSentence } from './defect-detail';
import { DefectFilters } from './defect-filters';
import { DefectTable } from './defect-table';

vi.mock('@/lib/actions/defects', () => ({ resolveDefectAction: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace: vi.fn(), refresh: vi.fn() }), usePathname: () => '/defects', useSearchParams: () => new URLSearchParams() }));

const prId = uuid();
const base = (overrides: Partial<Defect> = {}): Defect => ({
  id: uuid(),
  project: { id: uuid(), name: 'Spring launch' },
  repositoryId: uuid(),
  task: { id: uuid(), title: 'Build the briefs API', key: 'api', role: 'BACKEND' },
  pullRequest: { id: prId, number: 7, status: 'open', baseBranch: 'main' },
  reviewId: uuid(),
  release: null,
  releaseReviewId: null,
  source: 'security_review',
  severity: 'medium',
  category: 'logging',
  cwe: null,
  title: 'Logs the brief <b>body</b>',
  description: 'The handler logs the request body.',
  recommendation: 'Log only ids.',
  path: 'src/briefs.ts',
  line: 12,
  blocking: false,
  remediable: true,
  status: 'open',
  round: 1,
  resolvedAt: null,
  createdAt: '2026-10-10T09:00:00.000Z',
  updatedAt: '2026-10-10T09:00:00.000Z',
  ...overrides,
});
const detail = (overrides: Partial<DefectDetail> = {}): DefectDetail => {
  const d = base();
  return {
    ...d,
    repository: { id: d.repositoryId, name: 'spring-launch' },
    run: { id: uuid(), purpose: 'security_review' },
    review: { id: d.reviewId!, kind: 'security', round: 1 },
    fixedByReview: null,
    resolvedBy: null,
    resolutionReason: null,
    advisoryUrl: null,
    secretRuleId: null,
    secretPreview: null,
    pendingApprovalId: null,
    ...overrides,
  };
};

beforeEach(() => vi.mocked(resolveDefectAction).mockReset());

describe('Defects list (Phase 5 ux §6.1–6.2)', () => {
  it('labels the filters, shows a context line for link-only filters, and offers to clear them', () => {
    render(<DefectFilters projects={[{ id: 'p', label: 'Spring launch' }]} filters={{ pullRequestId: prId, status: 'open' }} context="Showing defects of pull request #7" />);
    const search = screen.getByRole('search', { name: 'Filter defects' });
    for (const label of ['Project', 'Status', 'Severity', 'Source']) expect(within(search).getByLabelText(label)).toBeInTheDocument();
    expect(within(search).getByLabelText('Status')).toHaveValue('open');
    expect(screen.getByText('Showing defects of pull request #7')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Show all defects' })).toHaveAttribute('href', '/defects?status=open');
    expect(screen.getByRole('link', { name: 'Clear filters' })).toHaveAttribute('href', '/defects');
  });

  it('shows both count lines with zeros kept', () => {
    render(<DefectCounts counts={{ byStatus: { open: 3, fixed: 1, accepted: 0, wont_fix: 0, obsolete: 0 }, bySeverity: { critical: 0, high: 2, medium: 2, low: 0 } }} />);
    const counts = screen.getByRole('region', { name: 'Defect counts' });
    expect(counts).toHaveTextContent('Open3·Fixed1·Accepted0·Won’t fix0·Obsolete0');
    expect(counts).toHaveTextContent('Critical0·High2·Medium2·Low0');
  });

  it('links each row by its title only, carrying the list filters back', () => {
    const { container } = render(<DefectTable items={[base(), base({ title: 'Repo advisory', pullRequest: null, source: 'audit', status: 'accepted' })]} from="/defects?status=open" />);
    const table = screen.getByRole('region', { name: 'Defects' });
    const links = within(table).getAllByRole('link');
    expect(links).toHaveLength(2);
    expect(links[0]).toHaveAccessibleName('Logs the brief <b>body</b>');
    expect(links[0]).toHaveAttribute('href', expect.stringMatching(/\?from=%2Fdefects%3Fstatus%3Dopen$/));
    expect(container.querySelector('b')).toBeNull();
    expect(within(table).getAllByRole('row')[1]).toHaveTextContent('Not blocking');
    expect(within(table).getAllByRole('row')[2]).toHaveTextContent('Dependency audit');
  });
});

describe('Defect detail (Phase 5 ux §6.4–6.5)', () => {
  it('words the status sentences', () => {
    const sentence = (d: DefectDetail) => render(<StatusSentence defect={d} />).container.textContent;
    expect(sentence(detail({ blocking: true }))).toBe('Open and blocking: pull request #7 can’t merge while this is open.');
    expect(sentence(detail({ pullRequest: { id: prId, number: 7, status: 'merged', baseBranch: 'main' } }))).toBe(
      'Open, not blocking: it was below the blocking severity when it was found, so it is tracked but doesn’t stop a merge. Its pull request merged, so this stays open as known debt until someone resolves it.',
    );
    expect(sentence(detail({ status: 'fixed', fixedByReview: { id: uuid(), round: 2 } }))).toBe('Fixed: a later review reported it fixed in round 2.');
    expect(sentence(detail({ status: 'wont_fix', resolvedBy: { id: uuid(), name: 'Ada Admin' }, resolvedAt: '2026-10-10T10:00:00.000Z' }))).toBe(
      'Marked won’t fix by Ada Admin on Oct 10, 2026, 10:00 AM UTC.',
    );
    expect(sentence(detail({ status: 'obsolete' }))).toBe('Obsolete: its pull request closed without merging, so the code it was found in never reached main.');
  });

  it('lists where it came from, and never shows a secret value', () => {
    const secret = detail({
      source: 'secrets',
      category: 'secrets',
      path: 'agent:summary',
      line: null,
      secretRuleId: 'github_token',
      secretPreview: 'ghp_… (40 chars)',
      recommendation: '',
      review: null,
      reviewId: null,
      release: null,
      releaseReviewId: null,
      run: { id: uuid(), purpose: 'task' },
    });
    render(
      <>
        <DefectAbout defect={secret} />
        <DefectText defect={secret} />
      </>,
    );
    expect(screen.getByText('The secret scanner (rule: GitHub token)')).toBeInTheDocument();
    expect(screen.getByText('The agent’s summary')).toBeInTheDocument();
    expect(screen.getByText(/The value isn’t stored or shown: only where it is and how long it is \(ghp_… \(40 chars\)\)\./)).toBeInTheDocument();
    expect(screen.getByText(/Remove the value from the code and load it from configuration/)).toBeInTheDocument();
    expect(screen.getByText('Standard advice from the scanner.')).toBeInTheDocument();
  });

  it('links the advisory only for an https advisory URL, and the review that found a defect', () => {
    const audit = detail({ source: 'audit', category: 'dependency', advisoryUrl: 'https://github.com/advisories/GHSA-xxxx', review: null, pullRequest: null });
    const { rerender } = render(
      <>
        <DefectAbout defect={audit} />
        <DefectText defect={audit} />
      </>,
    );
    expect(screen.getByRole('link', { name: 'Read the advisory (opens in a new tab)' })).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('Repository-wide: every pull request of spring-launch shares this advisory.')).toBeInTheDocument();
    expect(screen.getByText('Vulnerable dependency')).toBeInTheDocument();
    const reviewed = detail();
    rerender(<DefectAbout defect={reviewed} />);
    expect(screen.getByRole('link', { name: 'The Security review, round 1' })).toHaveAttribute('href', `/pull-requests/${prId}#review-${reviewed.review!.id}`);
  });

  it('routes blocking defects to the quality gate and shows viewers who can act', () => {
    const approvalId = uuid();
    const { rerender } = render(<DefectResolution defect={detail({ blocking: true, pendingApprovalId: approvalId })} manage />);
    expect(screen.getByText(/This defect blocks its pull request, so it’s decided with the quality gate, not here\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the decision' })).toHaveAttribute('href', `/approvals#approval-${approvalId}`);
    rerender(<DefectResolution defect={detail({ blocking: true })} manage={false} />);
    expect(screen.getByText(/It becomes fixed when a later review reports it fixed/)).toBeInTheDocument();
    rerender(<DefectResolution defect={detail()} manage={false} />);
    expect(screen.getByText('An owner or admin can accept this defect or mark it won’t fix.')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    rerender(<DefectResolution defect={detail({ status: 'accepted', resolvedBy: { id: uuid(), name: 'Ada Admin' }, resolutionReason: 'Known.', resolvedAt: '2026-10-10T10:00:00.000Z' })} manage />);
    expect(screen.getByRole('region', { name: 'Resolution' })).toHaveTextContent('DecisionAcceptedByAda AdminWhenOct 10, 2026, 10:00 AM UTCReasonKnown.');
  });

  it('asks for a decision and a reason, then focuses the Resolution heading after saving', async () => {
    vi.mocked(resolveDefectAction)
      .mockResolvedValueOnce({ status: 'error', message: 'Check the highlighted fields and try again.', fieldErrors: { status: ['Choose accept the risk or won’t fix.'] }, values: {} })
      .mockResolvedValueOnce({ status: 'success', message: '', announced: true });
    const d = detail();
    render(<DefectResolution defect={d} manage />);
    // No delay between keystrokes: the same events, without 18 timer turns that a loaded CPU stretches out.
    const user = userEvent.setup({ delay: null });
    const group = screen.getByRole('radiogroup', { name: 'Decision' });
    expect(within(group).getAllByRole('radio').every((radio) => !(radio as HTMLInputElement).checked)).toBe(true);
    await user.type(screen.getByLabelText(/^Reason/), 'Logs are internal.');
    expect(screen.getByText('18 / 1,000 characters')).toBeInTheDocument();
    const submit = screen.getByRole('button', { name: `Record decision for “${d.title}”` });
    await user.click(submit);
    // The fields remount for each action state (ActionForm); the typed reason and the choice live outside them.
    // Wait for the error state itself (it renders after the action resolves), then for focus on the first choice.
    expect(await screen.findByText('Choose accept the risk or won’t fix.', {}, { timeout: 5_000 })).toBeInTheDocument();
    await waitFor(() => expect(screen.getByRole('radio', { name: 'Accept the risk' })).toHaveFocus(), { timeout: 5_000 });
    expect(screen.getByLabelText(/^Reason/)).toHaveValue('Logs are internal.');
    await user.click(screen.getByRole('radio', { name: 'Won’t fix' }));
    await user.click(screen.getByRole('button', { name: /^Record decision/ }));
    // The action runs in a transition: wait for the second call instead of reading it straight after the click.
    await waitFor(() => expect(resolveDefectAction).toHaveBeenCalledTimes(2), { timeout: 5_000 });
    const data = vi.mocked(resolveDefectAction).mock.calls[1]![1] as FormData;
    expect(data.get('status')).toBe('wont_fix');
    expect(data.get('reason')).toBe('Logs are internal.');
    expect(data.get('pullRequestId')).toBe(prId);
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Resolution' })).toHaveFocus(), { timeout: 5_000 });
  }, 20_000);

  it('focuses the Resolution heading when the saved decision replaces the form before the result commits (QA D1)', async () => {
    const d = detail();
    const resolved = detail({ id: d.id, status: 'wont_fix', resolutionReason: 'Logs are internal.', resolvedAt: '2026-10-11T10:00:00.000Z', resolvedBy: { id: uuid(), name: 'Ada' } } as Partial<DefectDetail>);
    const view = { rerender: (_: React.ReactElement) => {} };
    // As on the page: revalidation swaps the form for the decision in the same commit as the action's result.
    vi.mocked(resolveDefectAction).mockImplementationOnce(async () => {
      view.rerender(<DefectResolution defect={resolved} manage />);
      return { status: 'success', message: '', announced: true };
    });
    const { rerender } = render(<DefectResolution defect={d} manage />);
    view.rerender = rerender;
    const user = userEvent.setup();
    await user.click(screen.getByRole('radio', { name: 'Won’t fix' }));
    await user.type(screen.getByLabelText(/^Reason/), 'Logs are internal.');
    await user.click(screen.getByRole('button', { name: /^Record decision/ }));
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Resolution' })).toHaveFocus(), { timeout: 5_000 });
    expect(screen.queryByRole('button', { name: /^Record decision/ })).not.toBeInTheDocument();
  }, 20_000);
});
