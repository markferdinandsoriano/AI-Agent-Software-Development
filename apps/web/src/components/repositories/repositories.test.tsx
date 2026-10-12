import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { sha, checkRun, passedChecks, pullRequestDetail, pullRequestSummary, repository } from '../../../test/repository-fixtures';
import { uuid } from '../../../test/project-fixtures';
import { ChecksSection } from './checks';
import { FilesChanged } from './files-changed';
import { OpenOnGitHub } from './parts';
import { BranchList, PullRequestTable } from './pull-request-table';
import { AgentSummary, MergeStateSection, PullRequestAbout } from './pull-request-view';
import { pullRequestCountText, RepositoryTable } from './repository-table';

describe('RepositoryTable (ux §3.2)', () => {
  it('links each repository by name, with status, project, provider, counts and the phone line', () => {
    const repo = repository({ name: 'task/very-long-name', pullRequestCounts: { open: 1, merged: 2, closed: 4 } });
    render(<RepositoryTable items={[repo, repository({ status: 'provisioning', pullRequestCounts: { open: 0, merged: 0, closed: 0 }, provider: 'github' })]} />);
    const table = screen.getByRole('region', { name: 'Repositories' });
    const rows = within(table).getAllByRole('row');
    expect(rows).toHaveLength(3);
    const first = rows[1]!;
    expect(within(first).getAllByRole('link')).toHaveLength(1);
    expect(within(first).getByRole('link', { name: 'task/very-long-name' })).toHaveAttribute('href', `/repositories/${repo.id}`);
    expect(first).toHaveTextContent('Ready');
    expect(first).toHaveTextContent('Spring launch · Local');
    expect(first).toHaveTextContent('1 open · 2 merged');
    expect(within(rows[2]!).getByText('Setting up')).toBeInTheDocument();
    expect(within(rows[2]!).getByText('None yet')).toBeInTheDocument();
    expect(within(rows[2]!).getAllByText('GitHub').length).toBeGreaterThan(0);
    expect(within(first).getByText('Local', { selector: 'span[title]' })).toHaveAttribute('title', 'Stored by the AI Company worker on its own machine');
  });
  it('words pull request counts', () => {
    expect(pullRequestCountText({ open: 0, merged: 0 })).toBe('None yet');
    expect(pullRequestCountText({ open: 0, merged: 3 })).toBe('0 open · 3 merged');
  });
});

describe('PullRequestTable and BranchList (ux §4.2–4.3)', () => {
  it('shows each pull request’s status, merge state, checks, task and branch, with the title as the only link', () => {
    const pr = pullRequestSummary({ number: 4, title: 'Build the web pages', branch: 'task/web-1', mergeState: 'waiting_for_dependencies' });
    const merged = pullRequestSummary({
      number: 3,
      status: 'merged',
      mergeState: 'merged',
      task: { ...pullRequestSummary().task, status: 'succeeded' },
      checks: { state: 'passed', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: 'passed' }, { step: 'test', status: 'passed' }] },
      mergedAt: '2026-10-10T10:00:00.000Z',
    });
    render(<PullRequestTable items={[pr, merged]} />);
    const rows = within(screen.getByRole('region', { name: 'Pull requests' })).getAllByRole('row');
    expect(within(rows[1]!).getAllByRole('link')).toHaveLength(1);
    expect(within(rows[1]!).getByRole('link', { name: '#4 Build the web pages' })).toHaveAttribute('href', `/pull-requests/${pr.id}`);
    expect(rows[1]).toHaveTextContent('Open · Waiting for dependencies');
    expect(rows[1]).toHaveTextContent('Checks running (1 of 3 done)');
    expect(within(rows[1]!).getAllByText('task/web-1').length).toBeGreaterThan(0);
    expect(rows[2]).toHaveTextContent('Checks passed');
    expect(rows[2]).toHaveTextContent('Merged · Checks passed');
  });

  it('shows “Not run” with its reason for checks a closed pull request never finished, even while the task runs again', () => {
    const closed = pullRequestSummary({
      status: 'closed',
      closedReason: 'cancelled',
      mergeState: 'closed_cancelled',
      checks: { state: 'not_run', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: null }, { step: 'test', status: null }] },
      closedAt: '2026-10-10T10:00:00.000Z',
    });
    render(<PullRequestTable items={[closed]} />);
    const row = within(screen.getByRole('region', { name: 'Pull requests' })).getAllByRole('row')[1]!;
    expect(row).toHaveTextContent('Not run. Checks did not finish before this pull request was merged or closed.');
    expect(row).not.toHaveTextContent('Checks running');
  });

  it('shows “Not run” for a merged pull request whose checks never finished, with the merged-or-closed reason', () => {
    const merged = pullRequestSummary({
      status: 'merged',
      mergeState: 'merged',
      task: { ...pullRequestSummary().task, status: 'succeeded' },
      checks: { state: 'not_run', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: 'passed' }, { step: 'test', status: null }] },
      mergedAt: '2026-10-10T10:00:00.000Z',
    });
    render(<PullRequestTable items={[merged]} />);
    const row = within(screen.getByRole('region', { name: 'Pull requests' })).getAllByRole('row')[1]!;
    expect(row).toHaveTextContent('Not run. Checks did not finish before this pull request was merged or closed.');
    expect(row).not.toHaveTextContent('Checks incomplete');
    // The pause between label and reason is screen-reader only; the visual stays two lines.
    expect(within(row).getByText('.', { selector: '.sr-only', normalizer: (t) => t.trim() })).toBeInTheDocument();
  });

  it('drops the merge state from the phone line when it repeats the status word, and keeps it when it adds a reason', () => {
    const mergedPr = pullRequestSummary({
      status: 'merged',
      mergeState: 'merged',
      task: { ...pullRequestSummary().task, status: 'succeeded' },
      checks: { state: 'passed', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: 'passed' }, { step: 'test', status: 'passed' }] },
      mergedAt: '2026-10-10T10:00:00.000Z',
    });
    const closedPlain = pullRequestSummary({
      status: 'closed',
      mergeState: 'closed',
      checks: { state: 'not_run', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: null }, { step: 'test', status: null }] },
      closedAt: '2026-10-10T10:00:00.000Z',
    });
    const closedConflict = pullRequestSummary({
      status: 'closed',
      closedReason: 'conflict',
      mergeState: 'closed_conflict',
      checks: { state: 'passed', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: 'passed' }, { step: 'test', status: 'passed' }] },
      closedAt: '2026-10-10T10:00:00.000Z',
    });
    render(<PullRequestTable items={[mergedPr, closedPlain, closedConflict]} />);
    const rows = within(screen.getByRole('region', { name: 'Pull requests' })).getAllByRole('row');
    const phoneLine = (row: HTMLElement) => within(row).getByRole('rowheader').querySelector('.sm\\:hidden');
    expect(phoneLine(rows[1]!)).toHaveTextContent(/^Merged · Checks passed$/);
    expect(phoneLine(rows[2]!)).toHaveTextContent(/^Closed · Not run$/);
    expect(phoneLine(rows[3]!)).toHaveTextContent(/^Closed · Closed: conflicted with main · Checks passed$/);
    // The tablet-and-up Merge column still shows the merge state on its own.
    expect(within(rows[1]!).getAllByRole('cell')[1]).toHaveTextContent(/^Merged$/);
  });

  it('puts the check state on the phone line after status and merge, hidden from tablet up so it never shows twice', () => {
    const closed = pullRequestSummary({
      status: 'closed',
      closedReason: 'cancelled',
      mergeState: 'closed_cancelled',
      checks: { state: 'not_run', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: null }, { step: 'test', status: null }] },
      closedAt: '2026-10-10T10:00:00.000Z',
    });
    const passed = pullRequestSummary({
      status: 'merged',
      mergeState: 'merged',
      task: { ...pullRequestSummary().task, status: 'succeeded' },
      checks: { state: 'passed', steps: [{ step: 'install', status: 'passed' }, { step: 'build', status: 'passed' }, { step: 'test', status: 'passed' }] },
      mergedAt: '2026-10-10T10:00:00.000Z',
    });
    render(<PullRequestTable items={[closed, passed]} />);
    const rows = within(screen.getByRole('region', { name: 'Pull requests' })).getAllByRole('row');
    const phoneLine = (row: HTMLElement) => within(row).getByRole('rowheader').querySelector('.sm\\:hidden');
    expect(phoneLine(rows[1]!)).toHaveTextContent(/^Closed · Closed: project cancelled · Not run$/);
    expect(phoneLine(rows[2]!)).toHaveTextContent(/^Merged · Checks passed$/);
    // The Checks column is the tablet-and-up copy.
    const checksCell = within(rows[1]!).getAllByRole('cell')[2]!;
    expect(checksCell).toHaveClass('hidden', 'sm:table-cell');
  });

  it('lists the target branch first, then one branch per pull request with its link and status word (GitHub ux §6.4)', () => {
    const id = uuid();
    render(<BranchList targetBranch="aico/shop" branches={[{ name: 'task/api-1', pullRequestId: id, pullRequestNumber: 2, status: 'merged', headSha: sha('a') }]} partial />);
    const items = screen.getAllByRole('listitem');
    expect(items[0]).toHaveTextContent('aico/shop· target branch');
    expect(items[1]).toHaveTextContent('task/api-1·PR #2· merged');
    expect(screen.getByRole('link', { name: 'PR #2' })).toHaveAttribute('href', `/pull-requests/${id}`);
    expect(screen.getByText(/Showing branches for the pull requests on this page\./)).toBeInTheDocument();
  });
});

describe('OpenOnGitHub (ux §0.4)', () => {
  it('appears only for the github provider with an https github.com URL, its name starting with the visible text', () => {
    const { rerender } = render(<OpenOnGitHub provider="local" url={null} subject="pull request #5" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    rerender(<OpenOnGitHub provider="local" url="https://github.com/o/r" subject="pull request #5" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    for (const url of ['javascript:alert(1)', 'http://github.com/o/r', 'https://evil.example/o/r', 'https://github.com.evil.example/o/r', 'not a url']) {
      rerender(<OpenOnGitHub provider="github" url={url} subject="pull request #5" />);
      expect(screen.queryByRole('link'), url).not.toBeInTheDocument();
    }
    rerender(<OpenOnGitHub provider="github" url="https://github.com/o/r/pull/5" subject="pull request #5" />);
    const link = screen.getByRole('link', { name: 'Open on GitHub (opens in a new tab): pull request #5' });
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(link).toHaveTextContent('Open on GitHub');
  });
});

describe('ChecksSection (ux §5.4)', () => {
  it('shows the newest commit open, earlier commits in one closed disclosure, and a named log download per step', () => {
    const pr = uuid();
    const first = [checkRun({ step: 'install', createdAt: '2026-10-10T09:00:00.000Z' }), checkRun({ step: 'build', status: 'failed', exitCode: 2, summary: 'tsc failed.', createdAt: '2026-10-10T09:01:00.000Z' })];
    const fixed = passedChecks(sha('c'), 'corrected').map((run) => ({ ...run, createdAt: run.createdAt.replace('T09', 'T10') }));
    render(<ChecksSection checkRuns={[...first, ...fixed]} pullRequestId={pr} prStatus="open" running={false} baseBranch="main" />);
    const heading = screen.getByRole('heading', { level: 3, name: 'Checks on commit ccccccc (current, after the agent’s fix)' });
    expect(within(heading).getByText('ccccccc')).toHaveAttribute('title', sha('c'));
    expect(screen.getByText(`Full commit SHA: ${sha('c')}`)).toHaveClass('sr-only');
    const current = screen.getByRole('region', { name: 'Checks on commit ccccccc' });
    expect(within(current).getAllByRole('row')).toHaveLength(4);
    const download = within(current).getByRole('link', { name: 'Download log: Install, passed, commit ccccccc' });
    expect(download).toHaveAttribute('href', `/api/check-runs/${fixed[0]!.id}/log?pr=${pr}`);
    expect(download).not.toHaveAttribute('download');
    expect(within(current).getAllByText('(12 KB)')).toHaveLength(3);
    const earlier = screen.getByText('Earlier checks (1 commit)').closest('details')!;
    expect(earlier).not.toHaveAttribute('open');
    expect(within(earlier).getByText('Exited with code 2. Details: tsc failed.', { exact: false })).toBeInTheDocument();
    expect(within(earlier).getByText('Test didn’t run because build failed.')).toBeInTheDocument();
    expect(screen.getByText('Each step runs in an isolated container. Install can reach the package registry; build and test have no network access.')).toBeInTheDocument();
    expect(screen.queryByText(/Logs over 256 KB/)).not.toBeInTheDocument();
  });

  it('says which step is running, and that there are no checks yet', () => {
    const { rerender } = render(<ChecksSection checkRuns={[checkRun({ logSizeBytes: 262_000 })]} pullRequestId={uuid()} prStatus="open" running baseBranch="main" />);
    expect(screen.getByText('Build is running.')).toBeInTheDocument();
    // Only the contract's flag says a log was cut, never its size.
    expect(screen.queryByText(/Logs over 256 KB/)).not.toBeInTheDocument();
    rerender(<ChecksSection checkRuns={[checkRun({ logSizeBytes: 1000, logTruncated: true })]} pullRequestId={uuid()} prStatus="open" running baseBranch="main" />);
    expect(screen.getByText('Logs over 256 KB keep their first and last parts; the file marks where text was removed.')).toBeInTheDocument();
    rerender(<ChecksSection checkRuns={[]} pullRequestId={uuid()} prStatus="open" running={false} baseBranch="main" />);
    expect(screen.getByText('No checks have run on this pull request yet.')).toBeInTheDocument();
    rerender(<ChecksSection checkRuns={[]} pullRequestId={uuid()} prStatus="open" running baseBranch="main" />);
    expect(screen.getByText('Checks are starting.')).toBeInTheDocument();
  });

  it('explains a step that couldn’t run without blaming the code', () => {
    render(<ChecksSection checkRuns={[checkRun({ status: 'error', exitCode: null, summary: '' })]} pullRequestId={uuid()} prStatus="closed" running={false} baseBranch="main" />);
    expect(screen.getAllByText('Couldn’t run').length).toBeGreaterThan(0);
    expect(screen.getByText(/This doesn’t mean the code is wrong; the task is retried\./)).toBeInTheDocument();
    expect(screen.getByText('Build and test didn’t run because install couldn’t run.')).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 3 })).not.toHaveTextContent('(current)');
  });
});

describe('FilesChanged (ux §5.5)', () => {
  it('counts files and lines and lists every path sorted, with words and an accessible line count', () => {
    render(
      <FilesChanged
        stats={[
          { path: 'web/z.ts', change: 'modified', additions: 3, deletions: 1, bytes: 1, binary: false },
          { path: 'api/a.png', change: 'added', additions: 0, deletions: 0, bytes: 9, binary: true },
        ]}
      />,
    );
    expect(screen.getByText('2 files · 3 lines added · 1 line removed. Counted by the system from the commit, not reported by the agent.')).toBeInTheDocument();
    const rows = within(screen.getByRole('region', { name: 'Files changed' })).getAllByRole('row');
    expect(rows[1]).toHaveTextContent('api/a.png');
    expect(rows[1]).toHaveTextContent('Added');
    expect(rows[1]).toHaveTextContent('Binary');
    expect(rows[2]).toHaveTextContent('Changed');
    expect(within(rows[2]!).getAllByText('3 added, 1 removed').length).toBeGreaterThan(0);
  });
  it('says when file details weren’t recorded', () => {
    render(<FilesChanged stats={[]} />);
    expect(screen.getByText('File details weren’t recorded for this pull request.')).toBeInTheDocument();
  });
});

describe('MergeStateSection (ux §5.3)', () => {
  it('says where a pull request stands and walks the four steps to merge in words', () => {
    const dependency = { id: uuid(), title: 'Build the briefs API', status: 'running' as const, assigneeRole: 'BACKEND' as const };
    const pr = pullRequestDetail({ mergeState: 'waiting_for_dependencies', checkRuns: passedChecks(), dependencies: [dependency] });
    render(<MergeStateSection pr={pr} manage />);
    expect(screen.getByRole('heading', { level: 2, name: 'Merge state' })).toBeInTheDocument();
    expect(screen.getByText('Status:').parentElement).toHaveTextContent(
      'Status: Waiting for dependencies. Checks passed. This pull request merges after “Build the briefs API” is merged.',
    );
    expect(screen.getByRole('link', { name: '“Build the briefs API”' })).toHaveAttribute('href', `/projects/${pr.project.id}#task-${dependency.id}`);
    expect(screen.getByRole('list', { name: 'Steps to merge' })).toHaveAttribute('role', 'list');
    const steps = within(screen.getByRole('list', { name: 'Steps to merge' })).getAllByRole('listitem');
    expect(steps.map((step) => step.textContent)).toEqual([
      'Checks pass on the branch — Done',
      'Tasks it depends on are merged — Waiting',
      'Branch is up to date with main — Not started',
      'Merged into main — Not yet',
    ]);
  });

  it('records the merge commit, and explains a conflict with the newer attempt', () => {
    const merged = pullRequestDetail({ status: 'merged', mergeState: 'merged', mergedSha: sha('e'), mergedAt: '2026-10-10T10:00:00.000Z', checkRuns: passedChecks() });
    const { unmount } = render(<MergeStateSection pr={merged} manage={false} />);
    expect(screen.getByText('Status:').parentElement).toHaveTextContent('Status: Merged. Merged into main Oct 10, 2026, 10:00 AM UTC as commit eeeeeee.');
    expect(screen.queryByText(/This change stays in main/)).not.toBeInTheDocument();
    unmount();
    const cancelled = { ...merged, project: { ...merged.project, status: 'cancelled' as const } };
    const again = render(<MergeStateSection pr={cancelled} manage={false} />);
    expect(screen.getByText(/cancelling a project doesn’t undo merges/)).toHaveTextContent('This change stays in main: cancelling a project doesn’t undo merges.');
    again.unmount();
    const newer = { id: uuid(), number: 6, status: 'open' as const, attempt: 2 };
    render(<MergeStateSection pr={pullRequestDetail({ status: 'closed', mergeState: 'closed_conflict', otherAttempts: [newer] })} manage />);
    expect(screen.getByText('Status:').parentElement).toHaveTextContent(
      'Status: Closed: conflicted with main. Closed without merging: this branch conflicted with changes merged into main. The task ran again from the latest main as attempt 2: Pull request #6',
    );
    expect(screen.getByRole('link', { name: 'Pull request #6' })).toHaveAttribute('href', `/pull-requests/${newer.id}`);
  });

  it('words the failed task for owners and viewers', () => {
    const failed = pullRequestDetail({ status: 'closed', mergeState: 'closed_failed', attempt: 3, task: { ...pullRequestDetail().task, status: 'failed' } });
    const { rerender } = render(<MergeStateSection pr={failed} manage />);
    expect(screen.getByText(/No attempts were left, so the task failed\. An owner or admin can retry it on the project page\./)).toBeInTheDocument();
    rerender(<MergeStateSection pr={failed} manage={false} />);
    expect(screen.getByText(/No attempts were left, so the task failed\.$/)).toBeInTheDocument();
  });
});

describe('PullRequestAbout and AgentSummary (ux §5.1, §5.6)', () => {
  it('lists the task, agent, branch, commit, attempt, traces and other attempts', () => {
    const other = { id: uuid(), number: 1, status: 'closed' as const, attempt: 1 };
    const pr = pullRequestDetail({ attempt: 2, otherAttempts: [other] });
    render(<PullRequestAbout pr={pr} />);
    expect(screen.getByRole('link', { name: '“Build the briefs API”' })).toHaveAttribute('href', `/projects/${pr.project.id}#task-${pr.task.id}`);
    expect(screen.getByText('· Backend Developer', { exact: false })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Bo Backend' })).toHaveAttribute('href', `/organization/agents/${pr.agent.id}`);
    expect(screen.getByText('Attempt 2 of 3')).toBeInTheDocument();
    expect(screen.getByTitle(sha('a'))).toHaveTextContent('aaaaaaa');
    expect(screen.getByText('FR-1')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '#1 (closed)' })).toHaveAttribute('href', `/pull-requests/${other.id}`);
  });

  it('renders the agent’s account as text with the caveat, and checks its test list against the commit', () => {
    const pr = pullRequestDetail({ codeChangeArtifactId: uuid(), codeChangeArtifactVersion: 2 });
    const { container } = render(<AgentSummary pr={pr} />);
    expect(
      screen.getByText(
        'Written by the Backend Developer agent. The files changed and check results above are recorded by the system; this summary is the agent’s own account and hasn’t been checked by a person. Review it before relying on it.',
      ),
    ).toBeInTheDocument();
    expect(screen.getByText('Added the briefs endpoint <script>alert(1)</script>.')).toBeInTheDocument();
    expect(container.querySelector('script')).toBeNull();
    expect(screen.getByRole('heading', { level: 3, name: 'Tests added (2)' })).toBeInTheDocument();
    const tests = screen.getAllByRole('listitem');
    expect(tests[0]).toHaveTextContent('api/src/briefs.test.ts');
    expect(tests[0]).not.toHaveTextContent('not in this commit');
    expect(tests[1]).toHaveTextContent('api/src/ghost.test.ts — not in this commit');
    expect(screen.getByText('None listed.')).toBeInTheDocument();
    const link = screen.getByRole('link', { name: 'Code change, version 2, for “Build the briefs API”' });
    expect(link).toHaveAttribute('href', `/artifacts/${pr.codeChangeArtifactId}`);
    expect(link).toHaveTextContent(/^Code change, version 2$/);
  });
});
