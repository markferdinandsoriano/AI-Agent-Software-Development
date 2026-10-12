import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { BoardTask, TaskStatusCounts } from '@aico/shared';
import { ba, uuid } from '../../../test/project-fixtures';
import { TaskBoard } from './task-board';

const replace = vi.fn();
vi.mock('next/navigation', () => ({ useRouter: () => ({ replace }), usePathname: () => '/tasks', useSearchParams: () => new URLSearchParams('projectId=p') }));

const card = (overrides: Partial<BoardTask> = {}): BoardTask => ({
  id: uuid(),
  kind: 'work',
  projectId: uuid(),
  projectName: 'Spring launch',
  projectSource: null,
  parentTaskId: null,
  title: 'Specify requirements',
  assigneeRole: 'BUSINESS_ANALYST',
  assignee: ba,
  status: 'running',
  blockedReason: null,
  attempts: 2,
  maxAttempts: 3,
  createdAt: '2026-10-10T09:00:00.000Z',
  updatedAt: '2026-10-10T09:05:00.000Z',
  finishedAt: null,
  latestPullRequest: null,
  approvalKind: null,
  release: null,
  waitingFor: null,
  ...overrides,
});
const zero: TaskStatusCounts = { pending: 0, awaiting_approval: 0, queued: 0, running: 0, succeeded: 0, failed: 0, blocked: 0, cancelled: 0 };
const empty = { pending: [], queued: [], running: [], awaiting: [], blocked: [], done: [], failed: [] };

let wide = true;
beforeEach(() => {
  replace.mockReset();
  wide = true;
  vi.stubGlobal('matchMedia', (query: string) => ({ matches: wide, media: query, addEventListener: () => {}, removeEventListener: () => {} }));
});

describe('TaskBoard', () => {
  it('renders seven labelled columns with API counts and cards linking to the task anchor', () => {
    const running = card();
    const blocked = card({ status: 'blocked', blockedReason: 'org_budget_exceeded', title: 'Blocked one' });
    const rejected = card({ status: 'cancelled', blockedReason: 'plan_rejected', title: 'Rejected one' });
    render(
      <TaskBoard
        columns={{ ...empty, running: [running], blocked: [blocked], failed: [rejected] }}
        counts={{ ...zero, running: 1, blocked: 1, cancelled: 60 }}
        initialColumn="running"
      />,
    );
    const board = screen.getByRole('region', { name: 'Task board' });
    expect(board).toHaveAttribute('tabindex', '0');
    expect(within(board).getAllByRole('heading', { level: 2 }).map((h) => h.getAttribute('aria-label'))).toEqual([
      'Pending, 0 tasks',
      'Queued, 0 tasks',
      'Running, 1 task',
      'Awaiting approval, 0 tasks',
      'Blocked, 1 task',
      'Done, 0 tasks',
      'Failed/Cancelled, 60 tasks',
    ]);
    const runningCard = screen.getByRole('article', { name: 'Specify requirements' });
    expect(within(runningCard).getByRole('link')).toHaveAttribute('href', `/projects/${running.projectId}#task-${running.id}`);
    expect(runningCard).toHaveTextContent('Attempt 2 of 3');
    expect(runningCard).toHaveTextContent('Business Analyst·Bea Analyst');
    expect(screen.getByRole('article', { name: 'Blocked one' })).toHaveTextContent('Stopped by a removed limit');
    expect(screen.getByRole('article', { name: 'Rejected one' })).toHaveTextContent('CancelledPlan rejected');
    expect(screen.getAllByText('No tasks.')).toHaveLength(4);
    expect(screen.getByText('Showing the newest 50 of 60. Filter by project, agent or role to see others.')).toBeInTheDocument();
  });

  it('adds each coding task’s pull request and the technical-plan wait (Phase 4 ux §12)', () => {
    const pr = (number: number, mergeState: 'waiting_for_dependencies' | 'merged' | 'closed_conflict') => ({ id: uuid(), number, mergeState, baseBranch: 'main' });
    const running = card({ title: 'Web', assigneeRole: 'FRONTEND', latestPullRequest: pr(4, 'waiting_for_dependencies') });
    const done = card({ title: 'API', status: 'succeeded', assigneeRole: 'BACKEND', latestPullRequest: pr(2, 'merged') });
    const failed = card({ title: 'Docs', status: 'failed', assigneeRole: 'FRONTEND', latestPullRequest: pr(5, 'closed_conflict') });
    const awaitingTech = card({ title: 'Design', status: 'awaiting_approval', assigneeRole: 'UI_UX', approvalKind: 'technical_plan' });
    const awaitingPlan = card({ title: 'Spec', status: 'awaiting_approval', approvalKind: 'project_plan' });
    const awaitingFallback = card({ title: 'Old web', status: 'awaiting_approval', assigneeRole: 'BACKEND' });
    render(
      <TaskBoard
        columns={{ ...empty, running: [running], done: [done], failed: [failed], awaiting: [awaitingTech, awaitingPlan, awaitingFallback] }}
        counts={{ ...zero, running: 1, succeeded: 1, failed: 1, awaiting_approval: 3 }}
        initialColumn="running"
      />,
    );
    expect(screen.getByRole('article', { name: 'Web' })).toHaveTextContent('Attempt 2 of 3 · PR #4: Waiting for dependencies');
    expect(screen.getByRole('article', { name: 'API' })).toHaveTextContent('Merged as PR #2');
    expect(screen.getByRole('article', { name: 'Docs' })).toHaveTextContent('FailedPR #5 closed');
    expect(screen.getByRole('article', { name: 'Design' })).toHaveTextContent('Technical plan waiting for approval');
    expect(screen.getByRole('article', { name: 'Spec' })).toHaveTextContent(/(?<!Technical )Plan waiting for approval/);
    expect(screen.getByRole('article', { name: 'Old web' })).toHaveTextContent('Technical plan waiting for approval');
    expect(within(screen.getByRole('article', { name: 'Web' })).getAllByRole('link')).toHaveLength(1);
  });

  it('names the pull request’s base branch in the merge words (ADR 0020)', () => {
    const rebasing = card({ title: 'Shop web', assigneeRole: 'FRONTEND', latestPullRequest: { id: uuid(), number: 7, mergeState: 'rebasing', baseBranch: 'aico/shop' } });
    render(<TaskBoard columns={{ ...empty, running: [rebasing] }} counts={{ ...zero, running: 1 }} initialColumn="running" />);
    expect(screen.getByRole('article', { name: 'Shop web' })).toHaveTextContent('PR #7: Updating with aico/shop');
  });

  it('shows the quality gate, review phases and a no-change result (Phase 5 ux §14)', () => {
    const reviewing = card({ title: 'Web', assigneeRole: 'FRONTEND', latestPullRequest: { id: uuid(), number: 4, mergeState: 'reviewing', baseBranch: 'main' } });
    const gate = card({ title: 'API', status: 'awaiting_approval', assigneeRole: 'BACKEND', approvalKind: 'quality_gate', latestPullRequest: { id: uuid(), number: 2, mergeState: 'awaiting_decision', baseBranch: 'main' } });
    const noChange = card({ title: 'Audit', status: 'succeeded', assigneeRole: 'SECURITY', attempts: 1 });
    render(
      <TaskBoard
        columns={{ ...empty, running: [reviewing], awaiting: [gate], done: [noChange] }}
        counts={{ ...zero, running: 1, awaiting_approval: 1, succeeded: 1 }}
        initialColumn="running"
      />,
    );
    expect(screen.getByRole('article', { name: 'Web' })).toHaveTextContent('Attempt 2 of 3 · PR #4: In review');
    expect(screen.getByRole('article', { name: 'API' })).toHaveTextContent('Quality gate waiting for a decision');
    expect(screen.getByRole('article', { name: 'Audit' })).toHaveTextContent('Finished without a change');
  });

  it('keeps a waiting task in Queued with the AC-40 line, using the server’s clock (Phase 7 ux §7.1)', () => {
    const waiting = card({ title: 'Spec', status: 'queued', waitingFor: { provider: 'anthropic', window: 'five_hour', resetsAt: '2026-10-11T14:00:00.000Z' } });
    render(<TaskBoard columns={{ ...empty, queued: [waiting] }} counts={{ ...zero, queued: 1 }} initialColumn="queued" renderedAt="2026-10-11T13:00:00.000Z" />);
    const article = screen.getByRole('article', { name: 'Spec' });
    expect(article).toHaveTextContent('Waiting for the Claude 5-hour window to reset at 14:00 UTC');
    expect(within(article).queryByRole('link', { name: 'See usage' })).not.toBeInTheDocument();
  });

  it('marks the release task and words its phase, the freeze telling the window waits apart (Phase 6 ux §12)', () => {
    const release = card({ kind: 'release', title: 'Release the project', assigneeRole: 'ENGINEERING_LEAD', status: 'queued', release: { releaseId: uuid(), version: '0.1.0', candidate: 2, status: 'verified', phase: 'waiting_for_window', waitingFor: null } });
    render(<TaskBoard columns={{ ...empty, queued: [release] }} counts={{ ...zero, queued: 1 }} initialColumn="queued" freezeActive />);
    const article = screen.getByRole('article', { name: 'Release the project' });
    expect(within(article).getByText('Release')).toBeInTheDocument();
    expect(within(article).getByText('Release v0.1.0-rc.2: Waiting: deploys frozen')).toBeInTheDocument();
  });

  it('is a focusable scroll region only at md and up', () => {
    wide = false;
    render(<TaskBoard columns={empty} counts={zero} initialColumn="pending" />);
    expect(screen.queryByRole('region', { name: 'Task board' })).not.toBeInTheDocument();
    expect(document.querySelector('[tabindex="0"]')).toBeNull();
  });

  it('shows one column at a time on phones through a labelled select that keeps the other filters', async () => {
    render(<TaskBoard columns={empty} counts={{ ...zero, running: 2 }} initialColumn="running" />);
    const select = screen.getByLabelText('Column');
    expect(within(select).getByRole('option', { name: 'Running (2)' })).toBeInTheDocument();
    const sections = screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.closest('section')!);
    expect(sections.filter((section) => section.classList.contains('flex'))).toHaveLength(1);
    await userEvent.setup().selectOptions(select, 'blocked');
    expect(select).toHaveFocus();
    expect(replace).toHaveBeenCalledWith('/tasks?projectId=p&column=blocked', { scroll: false });
    const shown = screen.getAllByRole('heading', { level: 2 }).filter((heading) => heading.closest('section')!.classList.contains('flex'));
    expect(shown.map((heading) => heading.getAttribute('aria-label'))).toEqual(['Blocked, 0 tasks']);
  });

  it('marks a card from an imported project with the provider icon', () => {
    const imported = card({ title: 'Imported task', projectSource: 'clickup' });
    const plain = card({ title: 'Plain task' });
    render(<TaskBoard columns={{ ...empty, running: [imported, plain] }} counts={{ ...zero, running: 2 }} initialColumn="running" />);
    expect(screen.getAllByRole('img', { name: 'Imported from ClickUp' })).toHaveLength(1);
    const article = screen.getByRole('article', { name: 'Imported task' });
    expect(within(article).getByRole('img', { name: 'Imported from ClickUp' })).toBeInTheDocument();
  });
});
