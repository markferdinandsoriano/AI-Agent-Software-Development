import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { Defect, ReviewDetail } from '@aico/shared';
import { uuid } from '../../../test/project-fixtures';
import { checkRun, gates, phase5PullRequest, pullRequestDetail, review, sha } from '../../../test/repository-fixtures';
import { CheckHistorySection } from './checks';
import { PullRequestDefects } from './pull-request-defects';
import { MergeStateSection, PrePhase5Notice, PullRequestAbout } from './pull-request-view';
import { QualityGateSection } from './quality-gate';
import { ReviewsSection } from './reviews';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

const defect = (overrides: Partial<Defect> = {}): Defect => ({
  id: uuid(),
  project: { id: uuid(), name: 'Spring launch' },
  repositoryId: uuid(),
  task: { id: uuid(), title: 'Build the briefs API', key: 'api', role: 'BACKEND' },
  pullRequest: { id: uuid(), number: 1, status: 'open', baseBranch: 'main' },
  reviewId: null,
  release: null,
  releaseReviewId: null,
  source: 'security_review',
  severity: 'high',
  category: 'injection',
  cwe: 'CWE-89',
  title: 'SQL built from input',
  description: 'The query concatenates input.',
  recommendation: 'Use parameters.',
  path: 'src/db.ts',
  line: 42,
  blocking: true,
  remediable: true,
  status: 'open',
  round: 0,
  resolvedAt: null,
  createdAt: '2026-10-10T09:00:00.000Z',
  updatedAt: '2026-10-10T09:00:00.000Z',
  ...overrides,
});

const counts = (byStatus: Partial<Record<'open' | 'fixed' | 'accepted' | 'wont_fix' | 'obsolete', number>> = {}) => ({
  byStatus: { open: 0, fixed: 0, accepted: 0, wont_fix: 0, obsolete: 0, ...byStatus },
  bySeverity: { critical: 0, high: 0, medium: 0, low: 0 },
});

describe('QualityGateSection (Phase 5 ux §3.2)', () => {
  it('shows the summary, fix rounds, eight rows with words, log and review links, and explanations', () => {
    const install = checkRun({ step: 'install' });
    const sec = review({ kind: 'security', verdict: 'changes_requested', counts: { critical: 0, high: 2, medium: 0, low: 0 } });
    const pr = phase5PullRequest({
      checkRuns: [install],
      reviews: [sec],
      remediationRounds: 1,
      gates: gates({
        install: { checkRunId: install.id },
        lint: { status: 'skipped', required: false, skipReason: 'template_v1', durationMs: null },
        security_review: { status: 'changes_requested', reviewId: sec.id },
      }),
    });
    render(<QualityGateSection pr={pr} running={false} defects={[]} />);
    expect(screen.getByRole('heading', { level: 2, name: 'Quality gate' })).toBeInTheDocument();
    expect(screen.getByText('Fix rounds used: 1 of 2.')).toBeInTheDocument();
    const table = screen.getByRole('region', { name: 'Quality gate results' });
    const rows = within(table).getAllByRole('row').slice(1);
    expect(rows).toHaveLength(8);
    expect(within(rows[2]!).getByRole('rowheader')).toHaveTextContent('Lint');
    expect(rows[2]).toHaveTextContent('Skipped');
    expect(rows[2]).toHaveTextContent('Required');
    expect(within(rows[0]!).getByRole('link', { name: 'Download log: Install, passed, commit aaaaaaa' })).toBeInTheDocument();
    expect(within(rows[6]!).getByRole('link', { name: 'Read the review: Security, first review' })).toHaveAttribute('href', `#review-${sec.id}`);
    expect(screen.getByText(/repository was created from project template version 1/)).toBeInTheDocument();
    expect(screen.getByText('2 blocking findings.', { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'See Security review, first review.' })).toHaveAttribute('href', `#review-${sec.id}`);
  });

  it('says the gate is unavailable when the policy exists but no gates came back', () => {
    render(<QualityGateSection pr={phase5PullRequest({ gates: [] })} running={false} defects={[]} />);
    expect(screen.getByText('The quality gate for this pull request isn’t available.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Try again' })).toBeInTheDocument();
  });
});

describe('ReviewsSection (Phase 5 ux §4)', () => {
  const pr = phase5PullRequest({ acceptanceCriteria: ['Persists briefs.', 'Rejects empty briefs.'], testPlanArtifactId: uuid() });
  const sec = review({ kind: 'security', round: 1, verdict: 'changes_requested', counts: { critical: 0, high: 1, medium: 1, low: 0 }, agent: { id: pr.agent.id, name: pr.agent.name } });
  const qa = review({ kind: 'qa', round: 1, verdict: 'passed' });
  const old = review({ kind: 'security', round: 0, verdict: 'changes_requested' });
  const linked = defect({ title: 'SQL built from input' });
  const synthesizedDefect = defect({ source: 'qa_review', category: 'missing_test', title: 'No test for empty briefs', path: null, line: null });
  const secDetail: ReviewDetail = {
    ...sec,
    project: { id: pr.project.id, name: pr.project.name },
    pullRequest: { id: pr.id, number: pr.number },
    task: { id: pr.task.id, title: pr.task.title },
    document: {
      kind: 'security',
      content: {
        summary: 'Checked the route. <script>x</script>',
        scope: ['input validation'],
        findings: [
          { id: 'SF-1', severity: 'medium', category: 'logging', path: 'src/log.ts', line: 3, title: 'Logs the brief', description: 'D', recommendation: 'R' },
          { id: 'SF-2', severity: 'high', category: 'injection', cwe: 'CWE-89', path: 'src/db.ts', line: 42, endLine: 44, title: 'SQL built from input', description: 'D2', recommendation: 'R2' },
        ],
        previousDefects: [{ defectId: linked.id, status: 'still_present', note: 'Still concatenated.' }],
      },
    },
    findingDefects: [{ findingId: 'SF-2', defectId: linked.id, synthesized: false, criterionIndex: null }],
  };
  const qaDetail: ReviewDetail = {
    ...qa,
    project: secDetail.project,
    pullRequest: secDetail.pullRequest,
    task: secDetail.task,
    document: {
      kind: 'qa',
      content: {
        summary: 'Criteria checked.',
        criteria: [
          { index: 1, status: 'covered', tests: [{ path: 'src/briefs.test.ts', name: 'persists' }], testCaseIds: ['TC-1'], notes: '' },
          { index: 2, status: 'not_covered', tests: [], testCaseIds: [], notes: '' },
        ],
        findings: [],
        previousDefects: [],
      },
    },
    findingDefects: [{ findingId: 'AC-2', defectId: synthesizedDefect.id, synthesized: true, criterionIndex: 2 }],
  };

  it('shows the newest round open, earlier rounds collapsed, findings sorted with the system’s words, criteria and caveat', () => {
    const { container } = render(
      <ReviewsSection
        pr={{ ...pr, reviews: [old, sec, qa] }}
        docs={{ [sec.id]: { ok: true, data: secDetail }, [qa.id]: { ok: true, data: qaDetail } }}
        defects={[linked, synthesizedDefect]}
        manage
      />,
    );
    expect(screen.getByRole('heading', { level: 3, name: 'After fix round 1 (current)' })).toBeInTheDocument();
    expect(screen.getByText('Earlier rounds (1)').closest('details')).not.toHaveAttribute('open');
    const security = document.getElementById(`review-${sec.id}`)!;
    expect(security).toHaveAttribute('tabindex', '-1');
    expect(security).toHaveTextContent('1 blocking finding. Decided by the system from the severities, not by the agent.');
    expect(security).toHaveTextContent('Same agent that wrote the change, in a separate call');
    expect(security).toHaveTextContent(`(full SHA ${sec.headSha})`);
    expect(within(security).getByTitle(sec.headSha)).toBeInTheDocument();
    expect(security).toHaveTextContent('Written by an AI agent.');
    expect(security).toHaveTextContent('Checked the route. <script>x</script>');
    expect(container.querySelector('script')).toBeNull();
    const findings = within(security).getAllByRole('article');
    expect(findings[0]).toHaveAccessibleName('SQL built from input');
    expect(findings[0]).toHaveTextContent('HighBlockingInjectionCWE-89CWE 89SF-2');
    expect(findings[0]).toHaveTextContent('In src/db.ts:42–44');
    expect(within(findings[0]!).getByRole('link', { name: 'Tracked as a defect: open' })).toHaveAttribute('href', `/defects/${linked.id}`);
    expect(findings[1]).toHaveTextContent('Not blocking');
    expect(within(security).getByText('still present')).toBeInTheDocument();
    const qaArticle = document.getElementById(`review-${qa.id}`)!;
    expect(qaArticle).toHaveTextContent('Acceptance criteria (1 of 2 covered)');
    const table = within(qaArticle).getByRole('region', { name: 'Acceptance criteria coverage, QA review round 1' });
    expect(table).toHaveTextContent('Rejects empty briefs.');
    expect(table).toHaveTextContent('Not covered — recorded as a missing test');
    expect(within(table).getAllByRole('link', { name: 'TC-1' })[0]).toHaveAttribute('href', `/artifacts/${pr.testPlanArtifactId}#TC-1`);
    expect(qaArticle).toHaveTextContent('Added by the system');
    expect(qaArticle).toHaveTextContent('Acceptance criterion 2 has no covering test');
  });

  it('shows the recorded counts when a document fails its integrity check, and a retry when it couldn’t load', () => {
    render(
      <ReviewsSection
        pr={{ ...pr, reviews: [sec, qa] }}
        docs={{
          [sec.id]: { ok: false, error: { status: 500, code: 'ARTIFACT_UNAVAILABLE', message: 'x' } },
          [qa.id]: { ok: false, error: { status: 0, code: 'API_UNREACHABLE', message: 'x' } },
        }}
        defects={[]}
        manage={false}
      />,
    );
    expect(screen.getByRole('note')).toHaveTextContent('This review can’t be shown');
    expect(screen.getByRole('note')).toHaveTextContent('Counts recorded by the system: 0 critical, 1 high, 1 medium, 0 low.');
    expect(screen.getByText('This review couldn’t be loaded.')).toBeInTheDocument();
  });

  it('shows only the verdict for skipped and invalid reviews', () => {
    const skipped = review({ kind: 'qa', verdict: 'skipped', skipReason: 'docs_only', hasDocument: false, agent: null, runId: null });
    const invalid = review({ kind: 'security', verdict: 'error', hasDocument: false });
    render(<ReviewsSection pr={{ ...pr, reviews: [skipped, invalid] }} docs={{}} defects={[]} manage />);
    expect(document.getElementById(`review-${skipped.id}`)).toHaveTextContent('Only documentation changed.');
    expect(document.getElementById(`review-${skipped.id}`)).not.toHaveTextContent('Written by an AI agent');
    expect(document.getElementById(`review-${invalid.id}`)).toHaveTextContent('No findings are shown: the agent’s output was invalid even after one correction');
    expect(within(document.getElementById(`review-${invalid.id}`)!).getByRole('link', { name: 'project page' })).toBeInTheDocument();
  });
});

describe('PullRequestDefects (Phase 5 ux §5)', () => {
  it('counts from the API, orders open blocking first, and links to the full list beyond 50', () => {
    const pr = phase5PullRequest({ defectCounts: { open: 2, blockingOpen: 1, openBySeverity: { critical: 0, high: 1, medium: 1, low: 0 }, blockingOpenBySeverity: { critical: 0, high: 1, medium: 0, low: 0 } } });
    const items = [defect({ title: 'Fixed one', status: 'fixed' }), defect({ title: 'Open note', blocking: false, severity: 'medium' }), defect({ title: 'Open blocker' })];
    render(<PullRequestDefects pr={pr} result={{ ok: true, data: { items, nextCursor: null, counts: counts({ open: 2, fixed: 58 }) } }} />);
    expect(screen.getByRole('heading', { name: 'Defects (60)' })).toBeInTheDocument();
    expect(screen.getByText('2 open (1 blocking) · 58 fixed')).toBeInTheDocument();
    const links = within(screen.getByRole('region', { name: `Defects in pull request #${pr.number}` })).getAllByRole('link');
    expect(links.map((link) => link.textContent)).toEqual(['Open blocker', 'Open note', 'Fixed one']);
    expect(screen.getByRole('link', { name: 'View all 60 defects of this pull request' })).toHaveAttribute('href', `/defects?pullRequestId=${pr.id}`);
  });

  it('words the empty states and a failed request', () => {
    const { rerender } = render(<PullRequestDefects pr={phase5PullRequest()} result={{ ok: true, data: { items: [], nextCursor: null, counts: counts() } }} />);
    expect(screen.getByText('No defects yet. Defects are recorded when the scans and reviews find something.')).toBeInTheDocument();
    rerender(<PullRequestDefects pr={phase5PullRequest({ status: 'merged' })} result={{ ok: true, data: { items: [], nextCursor: null, counts: counts() } }} />);
    expect(screen.getByText('No defects: the scans and reviews found nothing to record.')).toBeInTheDocument();
    rerender(<PullRequestDefects pr={phase5PullRequest()} result={{ ok: false, error: { status: 500, code: 'INTERNAL', message: 'Broken.' } }} />);
    expect(screen.getByRole('alert')).toHaveTextContent('Broken.');
    expect(screen.getByRole('heading', { level: 3 })).toBeInTheDocument();
  });
});

describe('Merge state, about and history on Phase 5 pull requests (§1.9, §3.1, §3.5)', () => {
  it('words the review, remediation, decision and rejection states, the accepted tail and the quality-gate step', () => {
    const { rerender } = render(<MergeStateSection pr={phase5PullRequest({ mergeState: 'reviewing' })} manage />);
    expect(screen.getByRole('region', { name: 'Merge state' })).toHaveTextContent(/Checks and scans passed on commit aaaaaaa\. The Security and QA agents are reviewing the change \(first review\)\./);
    expect(screen.getByRole('list', { name: 'Steps to merge' })).toHaveTextContent('Quality gate passes — In progress');
    expect(screen.getByRole('heading', { name: 'Merge state' })).toHaveAttribute('tabindex', '-1');
    rerender(<MergeStateSection pr={phase5PullRequest({ mergeState: 'awaiting_decision', remediationRounds: 2, defectCounts: { open: 3, blockingOpen: 3, openBySeverity: { critical: 0, high: 3, medium: 0, low: 0 }, blockingOpenBySeverity: { critical: 0, high: 3, medium: 0, low: 0 } } })} manage />);
    expect(screen.getByRole('region', { name: 'Merge state' })).toHaveTextContent(/3 blocking defects are still open after 2 of 2 fix rounds\. Nothing merges until an owner or admin accepts the risk/);
    rerender(
      <MergeStateSection
        pr={phase5PullRequest({ status: 'closed', mergeState: 'closed_gate_rejected', closedReason: 'gate_rejected', task: { ...pullRequestDetail().task, status: 'failed' } })}
        manage
        rejection={{ name: 'Olive Owner', at: '2026-10-10T10:00:00.000Z', reason: 'Too risky.' }}
      />,
    );
    expect(screen.getByRole('region', { name: 'Merge state' })).toHaveTextContent(/Closed without merging: Olive Owner rejected the quality gate Oct 10, 2026/);
    expect(screen.getByRole('region', { name: 'Merge state' })).toHaveTextContent(/Reason: “Too risky\.”\. Its open defects were marked obsolete\. The task failed\. An owner or admin can retry it/);
    expect(screen.getByRole('list', { name: 'Steps to merge' })).toHaveTextContent('Quality gate passes — Rejected');
    rerender(
      <MergeStateSection
        pr={phase5PullRequest({ status: 'merged', mergeState: 'merged', mergedAt: '2026-10-10T11:00:00.000Z', mergeReady: true, acceptedGate: { approvalId: uuid(), by: { id: uuid(), name: 'Olive Owner' }, at: '2026-10-10T10:00:00.000Z', defectCount: 2 } })}
        manage
      />,
    );
    expect(screen.getByRole('region', { name: 'Merge state' })).toHaveTextContent(/The quality gate was accepted by Olive Owner on Oct 10, 2026, 10:00 AM UTC with 2 blocking defects open\./);
    expect(screen.getByRole('list', { name: 'Steps to merge' })).toHaveTextContent('Quality gate passes — Done — accepted by an owner or admin');
  });

  it('adds the policy and cost rows, the pre-Phase-5 notice, and collapses the check history', () => {
    render(<PullRequestAbout pr={phase5PullRequest({ cost: { codingUsd: '0.012000', reviewUsd: '0.004000' } })} />);
    expect(screen.getByText(/Blocks at high severity or above · up to 2 fix rounds/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Current policy' })).toHaveAttribute('href', '/settings/quality');
    expect(screen.getByText('$0.012000 for coding and $0.004000 for reviews')).toBeInTheDocument();
    render(<PrePhase5Notice pr={pullRequestDetail({ status: 'merged' })} />);
    expect(screen.getByRole('note')).toHaveTextContent('Merged before quality gates existed');
    const runs = [checkRun({ step: 'install' }), checkRun({ step: 'install', headSha: sha('b'), trigger: 'remediation', createdAt: '2026-10-10T10:00:00.000Z' })];
    render(<CheckHistorySection checkRuns={runs} pullRequestId={uuid()} prStatus="open" roundsByHead={new Map([[sha('a'), 0], [sha('b'), 1]])} baseBranch="main" />);
    const history = screen.getByText('Check runs by commit (2 commits)').closest('details')!;
    expect(history).not.toHaveAttribute('open');
    expect(history).toHaveTextContent('(current, after fix round 1)');
  });
});
