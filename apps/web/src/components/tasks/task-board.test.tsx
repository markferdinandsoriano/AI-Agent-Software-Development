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
  projectId: uuid(),
  projectName: 'Spring launch',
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
    expect(screen.getByRole('article', { name: 'Blocked one' })).toHaveTextContent('Organization daily limit reached');
    expect(screen.getByRole('article', { name: 'Rejected one' })).toHaveTextContent('CancelledPlan rejected');
    expect(screen.getAllByText('No tasks.')).toHaveLength(4);
    expect(screen.getByText('Showing the newest 50 of 60. Filter by project, agent or role to see others.')).toBeInTheDocument();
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
});
