import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { checkRun, sha } from '../../../test/repository-fixtures';
import { deployment, environmentSummary, releaseDetail, releaseRef, releaseReview, releaseSummary } from '../../../test/release-fixtures';
import { ReleaseReviews } from './release-reviews';
import { Changelog, ReleaseChecks, ReleaseDefects, ReleaseDeployments, ReleaseImage, ReleaseReport } from './release-sections';
import { StagingVerification, WhereItIs } from './release-status';
import { ReleaseTable } from './release-table';

vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn() }) }));

describe('ReleaseTable (Phase 6 ux §4.2)', () => {
  it('links only the tag, words status and verdict, and marks production', () => {
    const released = releaseSummary({ status: 'released', finalTag: 'v0.1.0', candidate: 2, inProduction: true, verdict: 'passed', phase: null });
    const building = releaseSummary({ status: 'building', phase: 'checks', tag: 'v0.2.0-rc.1' });
    render(<ReleaseTable items={[released, building]} freezeActive={false} />);
    const table = screen.getByRole('region', { name: 'Releases' });
    expect(within(table).getAllByRole('link').map((l) => l.textContent)).toEqual(['v0.1.0', 'v0.2.0-rc.1']);
    expect(screen.getByText('candidate 2')).toBeInTheDocument();
    expect(screen.getAllByText('Released').length).toBeGreaterThan(0);
    expect(screen.getAllByText('Release checks').length).toBeGreaterThan(0);
    expect(screen.getAllByText('In production').length).toBeGreaterThan(0);
    expect(screen.getAllByText('no verdict yet').length).toBeGreaterThan(0);
  });
});

describe('WhereItIs (§5.2)', () => {
  it('states status, phase and verdict, the environments and the seven pipeline steps as words', () => {
    const release = releaseDetail({ status: 'verified', phase: 'waiting_for_window', verdict: 'passed' });
    const staging = environmentSummary({ currentRelease: releaseRef({ id: release.id, tag: release.tag }) });
    render(<WhereItIs release={release} environments={[staging]} phaseContext={{ freezeActive: true, freezeReason: 'Launch' }} productionTag={null} manage />);
    expect(screen.getByRole('heading', { name: 'Where it is' })).toHaveAttribute('id', 'status-heading');
    expect(screen.getByText('Verified on staging.')).toBeInTheDocument();
    expect(screen.getByText(/production deploys are frozen: “Launch”/)).toBeInTheDocument();
    expect(screen.getByText(/No blocking problem was found/)).toBeInTheDocument();
    expect(screen.getByText('Serving this release')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Open Beacon staging/ })).toBeInTheDocument();
    const pipeline = screen.getByRole('list', { name: 'Release pipeline' });
    expect(within(pipeline).getAllByRole('listitem')).toHaveLength(7);
    expect(within(pipeline).getByText(/^Production —/).textContent).toBe('Production — Waiting: deploys frozen');
  });

  it('offers the retry link after a step that ended the release', () => {
    const release = releaseDetail({
      status: 'build_failed',
      phase: null,
      checkRuns: [checkRun({ step: 'build', status: 'failed', headSha: sha('c'), trigger: 'release' })],
      image: { imageId: null, imageRef: null, sizeBytes: null, removedAt: null, hasManifest: false },
    });
    render(<WhereItIs release={release} environments={[]} phaseContext={{}} productionTag={null} manage />);
    expect(screen.getByRole('link', { name: 'Retry on the project page' })).toBeInTheDocument();
  });
});

describe('release sections', () => {
  it('lists all seven release checks with logs through the release-aware proxy', () => {
    const release = releaseDetail();
    render(<ReleaseChecks release={release} templateSkipsSmoke={false} />);
    const table = screen.getByRole('region', { name: `Release checks of ${release.tag}` });
    expect(within(table).getAllByRole('rowheader').map((cell) => cell.firstChild?.textContent)).toEqual([
      'Install',
      'Build',
      'Lint',
      'Test',
      'Dependency audit',
      'Image',
      'Smoke tests',
    ]);
    expect(within(table).getAllByRole('link', { name: /Download log/ })[0]).toHaveAttribute('href', expect.stringContaining(`?release=${release.id}`));
  });

  it('collapses the changelog after 20 entries and keeps titles as text', () => {
    const entries = Array.from({ length: 22 }, (_, i) => ({
      taskId: `0190a000-0000-7000-8000-${String(i).padStart(12, '0')}`,
      taskKey: `t${i}`,
      role: 'BACKEND' as const,
      title: i === 0 ? '<script>x</script>' : `Task ${i}`,
      pullRequestNumber: i + 1,
      pullRequestTitle: `PR ${i}`,
      commitSha: String(i % 10).repeat(40),
    }));
    render(<Changelog release={releaseDetail({ changelog: { entries, totalCount: 230 } })} baseTag={null} />);
    expect(screen.getByRole('heading', { name: 'Changelog (230)' })).toBeInTheDocument();
    expect(screen.getByText('Show all 22 entries')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '“<script>x</script>”' })).toBeInTheDocument();
    expect(screen.getByText('208 more merges aren’t listed: a changelog keeps the first 200.')).toBeInTheDocument();
  });

  it('ends the changelog with the earlier commits the cut did not read, only when there are some (V-33)', () => {
    const entry = { taskId: '0190a000-0000-7000-8000-000000000001', taskKey: 't1', role: 'BACKEND' as const, title: 'Task 1', pullRequestNumber: 1, pullRequestTitle: 'PR 1', commitSha: 'a'.repeat(40) };
    const { rerender } = render(<Changelog release={releaseDetail({ changelog: { entries: [entry], totalCount: 1, omittedEarlierCommits: 1234 } })} baseTag={null} />);
    const section = screen.getByRole('heading', { name: 'Changelog (1)' }).closest('section');
    expect(section?.lastElementChild).toHaveTextContent('and 1,234 earlier commits (not read)');
    rerender(<Changelog release={releaseDetail({ changelog: { entries: [entry], totalCount: 1, omittedEarlierCommits: 1 } })} baseTag={null} />);
    expect(screen.getByText('and 1 earlier commit (not read)')).toBeInTheDocument();
    rerender(<Changelog release={releaseDetail({ changelog: { entries: [entry], totalCount: 1 } })} baseTag={null} />);
    expect(screen.queryByText(/earlier commits? \(not read\)/)).not.toBeInTheDocument();
  });

  it('offers each report version as JSON and Markdown, and tells viewers reasons are hidden', () => {
    const release = releaseDetail({ reports: [{ id: 'a', version: 1, stage: 'verification', sizeBytes: 10, createdAt: '2026-10-10T09:00:00.000Z' }] });
    render(<ReleaseReport release={release} viewer />);
    expect(screen.getByText(/Decision reasons are hidden in your copy./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: `Download JSON: report version 1 of ${release.tag}` })).toHaveAttribute('href', `/api/releases/${release.id}/report?format=json&version=1`);
    expect(screen.getByRole('link', { name: `Download Markdown: report version 1 of ${release.tag}` })).toBeInTheDocument();
  });

  it('says the image was removed, and words defects and deployments', () => {
    const release = releaseDetail({
      image: { imageId: `sha256:${'b'.repeat(64)}`, imageRef: 'x', sizeBytes: 1, removedAt: '2026-10-11T00:00:00.000Z', hasManifest: false },
      deployments: [deployment({ reason: 'Because', trigger: 'manual', requestedBy: { id: 'u', name: 'Ada' } })],
    });
    const { rerender } = render(<ReleaseImage release={release} />);
    expect(screen.getByText(/Removed/)).toHaveTextContent('This release can’t be deployed again');
    expect(screen.getByText(`sha256:${'b'.repeat(12)}`)).toBeInTheDocument();
    rerender(<ReleaseDeployments release={release} viewer={false} />);
    expect(screen.getByText('Reason: “Because”')).toBeInTheDocument();
    rerender(<ReleaseDeployments release={release} viewer />);
    expect(screen.queryByText(/Reason:/)).not.toBeInTheDocument();
    rerender(<ReleaseDefects release={releaseDetail({ status: 'released', phase: null })} />);
    expect(screen.getByText('No release defects: the smoke tests and reviews found nothing to record.')).toBeInTheDocument();
  });
});

describe('StagingVerification and reviews (§5.5)', () => {
  it('waits for the switch before showing reviews', () => {
    render(<StagingVerification release={releaseDetail({ status: 'verifying', phase: 'smoke' })} docs={{}} stagingTagBefore={null} />);
    expect(screen.getByRole('heading', { name: 'Before the switch' })).toBeInTheDocument();
    expect(screen.getByText('Reviews start after staging switches to this candidate.')).toBeInTheDocument();
  });

  it('renders a review with the AI caveat, and the counts when its document is unavailable', () => {
    const review = releaseReview({ verdict: 'changes_requested', counts: { critical: 0, high: 2, medium: 0, low: 0 } });
    render(
      <ReleaseReviews
        reviews={[review]}
        docs={{ [review.id]: { ok: false, error: { status: 500, code: 'ARTIFACT_UNAVAILABLE', message: 'x' } } }}
        candidate={1}
        tag="v0.1.0-rc.1"
        block="high"
        defects={[]}
        running={null}
      />,
    );
    expect(screen.getByRole('heading', { name: 'Security release review' })).toBeInTheDocument();
    expect(screen.getByText(/2 blocking findings\./)).toBeInTheDocument();
    expect(screen.getByText(/Written by an AI agent. It read the whole app/)).toBeInTheDocument();
    expect(screen.getByText('This review can’t be shown')).toBeInTheDocument();
  });
});
