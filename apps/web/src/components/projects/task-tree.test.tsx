import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ba,
  baOutput,
  baOutputV2,
  ceo,
  ceoOutput,
  completedProject,
  elOutput,
  planningProject,
  pmOutput,
  project,
  run,
  task,
} from '../../../test/project-fixtures';
import { TaskTree } from './task-tree';

vi.mock('@/lib/actions/controls', () => ({ retryTaskAction: vi.fn() }));

const fetchMock = vi.fn();
beforeEach(() => {
  fetchMock.mockReset();
  vi.stubGlobal('fetch', fetchMock);
});
afterEach(() => vi.unstubAllGlobals());

/** Answers the on-demand output route for each task id. */
function serveOutputs(outputs: Record<string, { outputSchemaId: string; output: unknown }>) {
  fetchMock.mockImplementation(async (url: string) => {
    const taskId = /\/tasks\/([^/]+)\/output$/.exec(url)?.[1] ?? '';
    const found = outputs[taskId];
    return found ? Response.json({ taskId, ...found }) : Response.json({ error: { code: 'NOT_FOUND', message: 'none' } }, { status: 404 });
  });
}

async function expand(block: HTMLElement) {
  await userEvent.setup().click(within(block).getByRole('button', { name: 'Output' }));
}

function completed() {
  const detail = completedProject();
  serveOutputs({
    [detail.tasks[0]!.id]: { outputSchemaId: 'ceo.delegation', output: ceoOutput },
    [detail.tasks[1]!.id]: { outputSchemaId: 'business_analyst.requirements', output: baOutput },
  });
  return detail;
}

const DISCLOSURE = 'Outputs are written by AI agents and checked only against their required format. Review them before acting on them.';

describe('TaskTree', () => {
  it('renders the CEO task with its delegated tasks as nested lists', () => {
    render(<TaskTree project={completedProject()} manage />);
    const section = screen.getByRole('region', { name: 'Tasks' });
    expect(within(section).getByText('3 tasks · 3 finished')).toBeInTheDocument();
    expect(screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent)).toEqual(['Launch plan', 'Specify requirements', 'Plan the backlog']);
    const children = screen.getByRole('list', { name: 'Tasks delegated by Chief Executive' });
    expect(within(children).getAllByRole('article')).toHaveLength(2);
    expect(screen.getAllByText(DISCLOSURE)).toHaveLength(1);
  });

  it('renders the CEO plan on demand with links to the delegated tasks', async () => {
    const detail = completed();
    render(<TaskTree project={detail} manage />);
    const root = screen.getByRole('article', { name: 'Launch plan' });
    await expand(root);
    expect(within(root).getByRole('heading', { level: 4, name: 'Plan' })).toBeInTheDocument();
    expect(within(root).getByText('Start with requirements discovery.')).toBeInTheDocument();
    expect(within(root).getByText('2 tasks — shown below.')).toBeInTheDocument();
    const link = within(root).getByRole('link', { name: '“Specify requirements”' });
    expect(link).toHaveAttribute('href', `#task-${detail.tasks[1]?.id}`);
    expect(within(root).getAllByText(/· Business Analyst|· Product Manager/)).toHaveLength(2);
  });

  it('renders the Business Analyst sections collapsed with counts', async () => {
    render(<TaskTree project={completed()} manage />);
    const block = screen.getByRole('article', { name: 'Specify requirements' });
    await expand(block);
    expect(within(block).getByRole('heading', { level: 4, name: 'Summary' })).toBeInTheDocument();
    const stories = within(block).getByText('User stories (1)').closest('details');
    expect(stories).not.toHaveAttribute('open');
    expect(within(stories!).getByText('As a project owner, I want to submit a brief, so that work starts.')).toBeInTheDocument();
    const assumptions = within(block).getByText('Assumptions (0)').closest('details');
    expect(within(assumptions!).getByText('None listed.')).toBeInTheDocument();
    const fr = within(block).getByText('Functional requirements (1)').closest('details');
    expect(within(fr!).getByText('FR-1')).toBeInTheDocument();
    expect(within(fr!).getByText('Must')).toBeInTheDocument();
  });

  it('explains a legacy task recorded before its role could run in a static note', () => {
    render(<TaskTree project={completedProject()} manage />);
    const block = screen.getByRole('article', { name: 'Plan the backlog' });
    const note = within(block).getByRole('note');
    expect(note).toHaveTextContent('Why it’s blocked');
    expect(note).toHaveTextContent(
      'This task was recorded when Product Manager agents couldn’t run yet. It won’t start on its own. Product Manager agents run now, so a new project can include this work.',
    );
    expect(note).not.toHaveTextContent('Phase 3');
    expect(within(block).getByText('Unassigned')).toBeInTheDocument();
    expect(within(block).getByText('Blocked')).toBeInTheDocument();
    expect(within(block).queryByRole('status')).not.toBeInTheDocument();
  });

  it('says what a queued task waits for, with “See usage” for owners and admins only (Phase 7 ux §7.1)', () => {
    const reset = new Date(Date.now() + 3 * 86_400_000);
    reset.setUTCHours(14, 0, 0, 0);
    const weekday = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' }).format(reset);
    const waiting = task({ status: 'queued', waitingFor: { provider: 'anthropic', window: 'five_hour', resetsAt: reset.toISOString() } });
    const { unmount } = render(<TaskTree project={project({ tasks: [waiting] })} manage />);
    const block = screen.getByRole('article', { name: 'Launch plan' });
    expect(block).toHaveTextContent(new RegExp(`Waiting for the Claude 5-hour window to reset at ${weekday} 14:00 UTC( \\([^)]+ your time\\))?\\. It starts on its own after that\\.`));
    expect(within(block).getByRole('link', { name: 'See usage' })).toHaveAttribute('href', '/usage#subscriptions-heading');
    // A 24 px minimum target (SC 2.5.8).
    expect(within(block).getByRole('link', { name: 'See usage' })).toHaveClass('inline-block', 'min-h-6');
    expect(within(block).queryByRole('note')).not.toBeInTheDocument();
    unmount();
    render(<TaskTree project={project({ tasks: [waiting] })} manage={false} />);
    expect(screen.getByRole('article', { name: 'Launch plan' })).toHaveTextContent('Waiting for the Claude 5-hour window');
    expect(screen.queryByRole('link', { name: 'See usage' })).not.toBeInTheDocument();
  });

  it('explains a deferred run in the run history with its window and reset (Phase 7 ux §7.3)', () => {
    const root = task({ status: 'queued', attempts: 1 });
    const reset = new Date(Date.now() + 3 * 86_400_000);
    reset.setUTCHours(9, 0, 0, 0);
    const deferred = run(root.id, {
      status: 'deferred',
      failureCategory: 'provider_rate_limited',
      deferral: { provider: 'openai', window: 'seven_day', resetsAt: reset.toISOString() },
      costUsd: null,
    });
    render(<TaskTree project={project({ tasks: [root], runs: [deferred] })} manage />);
    const block = screen.getByRole('article', { name: 'Launch plan' });
    expect(within(block).getByText('Waiting for usage window')).toBeInTheDocument();
    expect(block).toHaveTextContent('Why it stopped: Codex’s weekly window reached its limit. Nothing failed and the attempt isn’t counted.');
    expect(block).not.toHaveTextContent('Why it failed');
    expect(within(block).getByRole('link', { name: 'See usage' })).toBeInTheDocument();
    expect(within(block).getByText('Not reported')).toBeInTheDocument();
    // On a phone the wide table scrolls inside its own named, focusable region; min-w-0 keeps its width from widening the
    // card's grid and scrolling the page sideways (SC 1.4.10; measured in Chromium at 375 px: 533 px before, 375 after).
    expect(block.querySelector('details')).toHaveClass('min-w-0');
    expect(within(block).getByRole('region', { name: 'Runs for Launch plan' })).toHaveAttribute('tabindex', '0');
  });

  it('shows each run with tokens, cost and the test-transport label', () => {
    render(<TaskTree project={completedProject()} manage />);
    const block = screen.getByRole('article', { name: 'Launch plan' });
    expect(within(block).getByText('API-equivalent $0.004200')).toBeInTheDocument();
    const runs = within(block).getByText('Runs (1)').closest('details');
    expect(runs).not.toHaveAttribute('open');
    const table = within(runs!).getByRole('table');
    expect(within(table).getByRole('rowheader', { name: /^Attempt 1/ })).toBeInTheDocument();
    expect(within(table).getByText('1,200 in / 350 out')).toBeInTheDocument();
    expect(within(table).getByText('42 s')).toBeInTheDocument();
    const cost = within(table).getByText('$0.004200').closest('td');
    expect(cost).toHaveTextContent('Test transport — generated by the test transport, not a real model call');
  });

  it('opens the runs of a failed task and explains each failure', () => {
    const root = task({ status: 'failed', attempts: 3 });
    const runs = [1, 2, 3].map((attempt) =>
      run(root.id, { attempt, status: 'failed', failureCategory: 'model_error', failureMessage: 'The model CLI exited with code 1.', costUsd: '0.000000' }),
    );
    render(<TaskTree project={project({ status: 'failed', tasks: [root], runs })} manage />);
    expect(screen.getByText('Failed after 3 attempts.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Retry “Launch plan”' })).toBeInTheDocument();
    expect(screen.getByText('Runs (3)').closest('details')).toHaveAttribute('open');
    expect(screen.getAllByText('Why it failed: The model call failed. Details: The model CLI exited with code 1.')).toHaveLength(3);
    expect(screen.getByRole('rowheader', { name: /^Attempt 2/ })).toHaveAccessibleDescription(
      'Why it failed: The model call failed. Details: The model CLI exited with code 1.',
    );
  });

  it('captions the run table and shows the start time in the attempt cell for narrow screens', () => {
    render(<TaskTree project={completedProject()} manage />);
    const table = screen.getAllByRole('table')[0]!;
    expect(table).toHaveAccessibleName('Runs for Launch plan');
    const header = within(table).getByRole('rowheader', { name: /^Attempt 1/ });
    expect(header.querySelector('time.sm\\:hidden')).not.toBeNull();
  });

  it('names a run agent that differs from the assignee', () => {
    const root = task({ status: 'running', attempts: 2, assignee: ceo });
    render(<TaskTree project={project({ tasks: [root], runs: [run(root.id, { agent: { ...ba, name: 'Old CEO' }, status: 'failed' }), run(root.id, { attempt: 2, status: 'running', finishedAt: null })] })} manage />);
    expect(screen.getByRole('rowheader', { name: /^Attempt 1 · Old CEO/ })).toBeInTheDocument();
    expect(screen.getByRole('rowheader', { name: /^Attempt 2(?! ·)/ })).toBeInTheDocument();
    expect(screen.getByText('Running — attempt 2 of 3.')).toBeInTheDocument();
    expect(screen.getByText('Runs (2)').closest('details')).toHaveAttribute('open');
  });

  it('never shows an attempt above the maximum (a shutdown requeue keeps counting attempts)', () => {
    const root = task({ status: 'running', attempts: 4, maxAttempts: 3 });
    render(<TaskTree project={project({ tasks: [root] })} manage />);
    expect(screen.getByText('Running — attempt 4.')).toBeInTheDocument();
    expect(screen.queryByText(/attempt 4 of 3/)).not.toBeInTheDocument();
  });

  it('renders agent text as text, never as markup', async () => {
    const root = task({ status: 'succeeded', hasOutput: true });
    serveOutputs({ [root.id]: { outputSchemaId: 'ceo.delegation', output: { summary: '<script>alert(1)</script><b>bold</b>', delegations: [] } } });
    const { container } = render(<TaskTree project={project({ tasks: [root] })} manage />);
    await expand(screen.getByRole('article', { name: 'Launch plan' }));
    expect(screen.getByText('<script>alert(1)</script><b>bold</b>')).toBeInTheDocument();
    expect(container.querySelector('script, b')).toBeNull();
    expect(screen.getByText('The CEO didn’t delegate any tasks.')).toBeInTheDocument();
  });

  it('falls back to raw text for output it cannot parse', async () => {
    const root = task({ status: 'succeeded', hasOutput: true });
    serveOutputs({ [root.id]: { outputSchemaId: 'ceo.delegation', output: { unexpected: true } } });
    render(<TaskTree project={project({ tasks: [root] })} manage />);
    await expand(screen.getByRole('article', { name: 'Launch plan' }));
    expect(screen.getByRole('heading', { level: 4, name: 'Output' })).toBeInTheDocument();
    expect(screen.getByText('This output can’t be shown in a structured form, so it’s shown as text.')).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'Raw output' })).toHaveTextContent('"unexpected": true');
  });

  it('shows the queued and waiting status lines with links to dependencies', async () => {
    const root = task({ status: 'succeeded', hasOutput: true });
    const first = task({ parentTaskId: root.id, title: 'First', status: 'queued', assigneeRole: 'BUSINESS_ANALYST', assignee: ba, outputSchemaId: 'business_analyst.requirements' });
    const second = task({ parentTaskId: root.id, title: 'Second', status: 'pending', dependsOnTaskIds: [first.id], assigneeRole: 'BUSINESS_ANALYST', assignee: ba });
    render(<TaskTree project={project({ tasks: [root, first, second] })} manage />);
    expect(screen.getByText('Queued. It starts when the worker picks it up.')).toBeInTheDocument();
    const block = screen.getByRole('article', { name: 'Second' });
    expect(block).toHaveTextContent('Waiting for: “First”.');
    expect(block).toHaveTextContent('Depends on: “First”');
    expect(within(block).getByRole('list', { name: 'Depends on:' })).toBeInTheDocument();
    await userEvent.setup().click(within(block).getAllByRole('link', { name: '“First”' })[0]!);
    expect(screen.getByRole('article', { name: 'First' })).toHaveFocus();
  });

  it('links owners and admins to agent registration for a task without an eligible agent', () => {
    const root = task({ status: 'succeeded', hasOutput: true });
    const orphan = task({ parentTaskId: root.id, title: 'Spec', status: 'blocked', blockedReason: 'no_eligible_agent', assigneeRole: 'BUSINESS_ANALYST', assignee: null });
    const detail = project({ tasks: [root, orphan] });
    const { unmount } = render(<TaskTree project={detail} manage />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('No Business Analyst agent was available when this task was created');
    expect(within(note).getByRole('link', { name: 'Register an agent' })).toHaveAttribute('href', '/organization/agents/new');
    expect(note).toHaveTextContent('This task can’t be retried. Register an agent, then start a new project.');
    unmount();
    render(<TaskTree project={detail} manage={false} />);
    const viewerNote = screen.getByRole('note');
    expect(within(viewerNote).queryByRole('link')).not.toBeInTheDocument();
    expect(viewerNote).toHaveTextContent('An owner or admin can register one.');
  });

  it('explains dependency, availability and budget blocks', () => {
    const root = task({ status: 'succeeded', hasOutput: true });
    const failed = task({ parentTaskId: root.id, title: 'Spec', status: 'failed', attempts: 3, assigneeRole: 'BUSINESS_ANALYST', assignee: ba });
    const dependent = task({ parentTaskId: root.id, title: 'Design', status: 'blocked', blockedReason: 'dependency_not_satisfiable', dependsOnTaskIds: [failed.id], assigneeRole: 'BUSINESS_ANALYST', assignee: ba });
    const archived = task({ parentTaskId: root.id, title: 'Archive case', status: 'blocked', blockedReason: 'agent_unavailable', assigneeRole: 'BUSINESS_ANALYST', assignee: { ...ba, archived: true } });
    const budget = task({ parentTaskId: root.id, title: 'Budget case', status: 'blocked', blockedReason: 'budget_exceeded', assigneeRole: 'BUSINESS_ANALYST', assignee: ba });
    render(<TaskTree project={project({ status: 'failed', tasks: [root, failed, dependent, archived, budget], runs: [run(budget.id, { agent: ba, status: 'budget_exceeded' })] })} manage />);
    expect(screen.getByRole('article', { name: 'Design' })).toHaveTextContent('This task depends on “Spec”, which failed, so it can’t start. If that task is retried, this one is reopened.');
    const archivedBlock = screen.getByRole('article', { name: 'Archive case' });
    expect(archivedBlock).toHaveTextContent('Bea Analyst was archived before this task started.');
    expect(within(archivedBlock).getByText('Archived')).toBeInTheDocument();
    const budgetBlock = screen.getByRole('article', { name: 'Budget case' });
    expect(budgetBlock).toHaveTextContent(
      'Bea Analyst reached a run limit, so the run was stopped and its output wasn’t used: its tokens-per-run limit, or a daily cost limit before those were removed.',
    );
    expect(within(budgetBlock).getByRole('link', { name: 'Review Bea Analyst' })).toHaveAttribute('href', `/organization/agents/${ba.id}`);
    expect(within(budgetBlock).getByText('Runs (1)').closest('details')).toHaveAttribute('open');
    expect(
      within(budgetBlock).getByText('Stopped by a run limit: the agent’s tokens per run, or a daily cost limit before those were removed. The output was not used.'),
    ).toBeInTheDocument();
  });

  it('shows the output disclosure only for succeeded tasks with output, and keeps the loaded output', async () => {
    const detail = completed();
    render(<TaskTree project={detail} manage />);
    expect(within(screen.getByRole('article', { name: 'Plan the backlog' })).queryByRole('button', { name: 'Output' })).not.toBeInTheDocument();
    const root = screen.getByRole('article', { name: 'Launch plan' });
    const button = within(root).getByRole('button', { name: 'Output' });
    expect(button).toHaveAttribute('aria-expanded', 'false');
    expect(button).toHaveAttribute('aria-controls', `task-${detail.tasks[0]!.id}-output`);
    const user = userEvent.setup();
    await user.click(button);
    expect(button).toHaveAttribute('aria-expanded', 'true');
    expect(button).toHaveFocus();
    expect(await within(root).findByText('Start with requirements discovery.')).toBeInTheDocument();
    expect(fetchMock).toHaveBeenCalledWith(`/api/projects/${detail.id}/tasks/${detail.tasks[0]!.id}/output`, { cache: 'no-store' });
    await user.click(button);
    expect(within(root).getByText('Start with requirements discovery.')).not.toBeVisible();
    await user.click(button);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('says when an output can’t be loaded, offers Try again, and words a missing output', async () => {
    const root = task({ status: 'succeeded', hasOutput: true });
    fetchMock.mockRejectedValueOnce(new TypeError('offline'));
    render(<TaskTree project={project({ tasks: [root] })} manage />);
    const block = screen.getByRole('article', { name: 'Launch plan' });
    await expand(block);
    expect(await within(block).findByText('Couldn’t load this output.')).toBeInTheDocument();
    const status = within(block).getByRole('status');
    expect(status).toHaveTextContent('Couldn’t load this output.');
    expect(within(block).getByRole('button', { name: 'Output' })).toHaveFocus();
    serveOutputs({});
    await userEvent.setup().click(within(block).getByRole('button', { name: 'Try again' }));
    expect(await within(block).findByText('This output is no longer available.')).toBeInTheDocument();
    expect(within(block).getByRole('status')).toBe(status);
    expect(within(block).queryByRole('button', { name: 'Try again' })).not.toBeInTheDocument();
  });

  it('shows the plan-approval and cancellation status lines', () => {
    const root = task({ status: 'succeeded', hasOutput: true });
    const waiting = task({ parentTaskId: root.id, title: 'Spec', status: 'awaiting_approval', assigneeRole: 'BUSINESS_ANALYST', assignee: ba });
    const rejected = task({ parentTaskId: root.id, title: 'Rejected', status: 'cancelled', blockedReason: 'plan_rejected', assigneeRole: 'BUSINESS_ANALYST', assignee: ba });
    const cancelled = task({ parentTaskId: root.id, title: 'Stopped', status: 'cancelled', assigneeRole: 'BUSINESS_ANALYST', assignee: ba });
    const approvalId = '0190a000-0000-7000-8000-00000000abcd';
    render(<TaskTree project={project({ tasks: [root, waiting, rejected, cancelled], pendingApprovalId: approvalId })} manage />);
    const spec = screen.getByRole('article', { name: 'Spec' });
    expect(spec).toHaveTextContent('Waiting for the plan to be approved.');
    expect(within(spec).getByRole('link', { name: 'Review the plan' })).toHaveAttribute('href', `/approvals#approval-${approvalId}`);
    expect(within(spec).getByText('Awaiting approval')).toBeInTheDocument();
    const rejectedBlock = screen.getByRole('article', { name: 'Rejected' });
    expect(rejectedBlock).toHaveTextContent('Not run: the CEO’s plan was rejected.');
    expect(within(rejectedBlock).getByRole('link', { name: 'See the decision' })).toHaveAttribute('href', '/approvals');
    expect(screen.getByRole('article', { name: 'Stopped' })).toHaveTextContent('Not run: the project was cancelled.');
    expect(screen.queryByRole('button', { name: /^Retry/ })).not.toBeInTheDocument();
  });

  it('offers Retry by role and agent state', () => {
    const root = task({ status: 'succeeded', hasOutput: true });
    const org = task({ parentTaskId: root.id, title: 'Org', status: 'blocked', blockedReason: 'org_budget_exceeded', assigneeRole: 'BUSINESS_ANALYST', assignee: ba });
    const off = task({ parentTaskId: root.id, title: 'Off', status: 'failed', attempts: 1, assigneeRole: 'BUSINESS_ANALYST', assignee: { ...ba, enabled: false } });
    const gone = task({ parentTaskId: root.id, title: 'Gone', status: 'failed', attempts: 1, assigneeRole: 'BUSINESS_ANALYST', assignee: { ...ba, archived: true } });
    const detail = project({ status: 'failed', tasks: [root, org, off, gone] });
    const { unmount } = render(<TaskTree project={detail} manage />);
    const orgBlock = screen.getByRole('article', { name: 'Org' });
    expect(orgBlock).toHaveTextContent(
      'The organization had reached its daily cost limit before this task could run, so no model call was made. Dollar limits no longer exist. Retry the task to run it.',
    );
    expect(within(orgBlock).queryByRole('link', { name: /Budget/ })).not.toBeInTheDocument();
    expect(within(orgBlock).getByRole('button', { name: 'Retry “Org”' })).toBeInTheDocument();
    const offBlock = screen.getByRole('article', { name: 'Off' });
    expect(offBlock).toHaveTextContent('Re-enable Bea Analyst before retrying this task.');
    expect(within(offBlock).queryByRole('button', { name: /^Retry/ })).not.toBeInTheDocument();
    expect(screen.getByRole('article', { name: 'Gone' })).toHaveTextContent('Bea Analyst is archived, so this task can’t be retried.');
    unmount();
    render(<TaskTree project={detail} manage={false} />);
    expect(screen.queryByRole('button', { name: /^Retry/ })).not.toBeInTheDocument();
    expect(screen.getAllByText('An owner or admin can retry it.')).toHaveLength(3);
  });

  it('words legacy blocks for later roles with the phase they start in', () => {
    const root = task({ status: 'succeeded' });
    const fe = task({ parentTaskId: root.id, title: 'FE', status: 'blocked', blockedReason: 'role_not_runnable_until_phase_3', assigneeRole: 'FRONTEND', assignee: null });
    const qa = task({ parentTaskId: root.id, title: 'QA', status: 'blocked', blockedReason: 'role_not_runnable_until_phase_3', assigneeRole: 'QA', assignee: null });
    render(<TaskTree project={project({ tasks: [root, fe, qa] })} manage />);
    expect(within(screen.getByRole('article', { name: 'FE' })).getByRole('note')).toHaveTextContent(
      'This task was recorded when Frontend Developer agents couldn’t run yet. It won’t start on its own. Frontend Developer agents run now, so a new project can include this work.',
    );
    expect(within(screen.getByRole('article', { name: 'QA' })).getByRole('note')).toHaveTextContent('QA Engineer agents run now, so a new project can include this work.');
  });

  it('names the task’s role when no agent was available', () => {
    const root = task({ status: 'succeeded' });
    const pmTask = task({ parentTaskId: root.id, title: 'Backlog', status: 'blocked', blockedReason: 'no_eligible_agent', assigneeRole: 'PRODUCT_MANAGER', assignee: null });
    render(<TaskTree project={project({ tasks: [root, pmTask] })} manage />);
    expect(screen.getByRole('note')).toHaveTextContent('No Product Manager agent was available when this task was created');
  });
});

describe('TaskTree: Phase 3 planning', () => {
  it('links to the project’s artifacts and handoff timeline', () => {
    const detail = planningProject();
    render(<TaskTree project={detail} manage />);
    expect(screen.getByRole('link', { name: 'Artifacts for this project' })).toHaveAttribute('href', `/artifacts?projectId=${detail.id}`);
    expect(screen.getByRole('link', { name: 'Handoff timeline' })).toHaveAttribute('href', `/conversations?projectId=${detail.id}`);
  });

  it('lists each planning task’s artifacts after its status line', () => {
    const detail = planningProject();
    render(<TaskTree project={detail} manage />);
    const block = screen.getByRole('article', { name: 'Specify requirements' });
    expect(within(block).getByText('Artifacts:')).toBeInTheDocument();
    expect(within(block).getByRole('link', { name: 'Requirements, version 1, for “Specify requirements”' })).toHaveAttribute(
      'href',
      `/artifacts/${detail.tasks[1]!.artifacts[0]!.id}`,
    );
  });

  it('words a legacy CEO delegation to a role that runs now as a record (Phase 4 ux §8.1)', () => {
    render(<TaskTree project={planningProject()} manage />);
    const note = within(screen.getByRole('article', { name: 'Build the web app' })).getByRole('note');
    expect(note).toHaveTextContent(
      'This task was recorded when Frontend Developer agents couldn’t run yet. It won’t start on its own. Frontend Developer agents run now, so a new project can include this work.',
    );
    expect(note).not.toHaveTextContent('Phase 4');
  });

  it('groups the Eng Lead’s engineering tasks as compact blocks with phase lines and resolved traces', () => {
    const detail = planningProject();
    const [, requirements, backlog, plan] = detail.tasks;
    render(<TaskTree project={detail} manage />);
    const list = screen.getByRole('list', { name: 'Engineering tasks from Eli Lead' });
    expect(within(list).getAllByRole('article')).toHaveLength(2);
    const leadItem = list.closest('li')!;
    expect(within(leadItem).getByText(/^2 engineering tasks proposed in the technical plan: 2 recorded before their roles could run\./)).toBeInTheDocument();
    expect(within(list).getByRole('article', { name: 'Build the API' })).toHaveTextContent('Recorded before Backend Developer agents could run.');
    expect(within(leadItem).getByRole('link', { name: 'Read the technical plan' })).toHaveAttribute('href', `/artifacts/${plan!.artifacts[0]!.id}`);

    const qa = within(list).getByRole('article', { name: 'Test the release' });
    expect(qa).toHaveAttribute('id', `task-${detail.tasks[6]!.id}`);
    expect(within(qa).getByRole('note')).toHaveTextContent('This task was recorded before QA Engineer agents could run. They run now: retry it');
    expect(within(qa).getByText('No agent yet')).toBeInTheDocument();
    expect(within(qa).getByText('Estimate: S')).toBeInTheDocument();
    expect(within(qa).getByText('Blocked')).toBeInTheDocument();
    expect(within(qa).getByRole('link', { name: 'ST-1' })).toHaveAttribute('href', `/artifacts/${backlog!.artifacts[0]!.id}#ST-1`);
    expect(within(qa).getByRole('link', { name: 'NFR-1' })).toHaveAttribute('href', `/artifacts/${requirements!.artifacts[0]!.id}#NFR-1`);
    expect(within(qa).queryByRole('link', { name: 'XX-9' })).not.toBeInTheDocument();
    expect(within(qa).getByText('XX-9')).toBeInTheDocument();
    expect(within(qa).getByRole('link', { name: '“Build the API”' })).toHaveAttribute('href', `#task-${detail.tasks[5]!.id}`);
    const details = within(qa).getByText('Objective and acceptance criteria').closest('details');
    expect(details).not.toHaveAttribute('open');
    expect(within(details!).getByText('Cover it.')).toBeInTheDocument();
    expect(within(qa).getByRole('button', { name: 'Retry “Test the release”' })).toBeInTheDocument();
  });

  it('renders BA v2 ids, and the PM and Eng Lead summaries with links to their documents', async () => {
    const detail = planningProject();
    const [, requirements, backlog, plan] = detail.tasks;
    serveOutputs({
      [requirements!.id]: { outputSchemaId: 'business_analyst.requirements', output: baOutputV2 },
      [backlog!.id]: { outputSchemaId: 'product_manager.backlog', output: pmOutput },
      [plan!.id]: { outputSchemaId: 'engineering_lead.technical_plan', output: elOutput },
    });
    render(<TaskTree project={detail} manage />);
    const baBlock = screen.getByRole('article', { name: 'Specify requirements' });
    await expand(baBlock);
    expect(within(baBlock).getByText('User stories (1)').closest('details')).toHaveTextContent('US-1');
    expect(within(baBlock).getByText('NFR-1 · Pages meet WCAG 2.2 AA.')).toBeInTheDocument();

    const pmBlock = screen.getByRole('article', { name: 'Plan the backlog' });
    await expand(pmBlock);
    expect(within(pmBlock).getByRole('heading', { level: 4, name: 'Summary' })).toBeInTheDocument();
    expect(within(pmBlock).getByText('1 epic and 1 story: 1 must, 0 should, 0 could, 0 won’t.')).toBeInTheDocument();
    expect(within(pmBlock).getByRole('link', { name: 'Read the full backlog' })).toHaveAttribute('href', `/artifacts/${backlog!.artifacts[0]!.id}`);

    const elBlock = screen.getByRole('article', { name: 'Write the technical plan' });
    await expand(elBlock);
    expect(within(elBlock).getByText('2 components, 1 decision, 2 engineering tasks (listed below).')).toBeInTheDocument();
    expect(within(elBlock).getByRole('link', { name: 'Read the full technical plan' })).toHaveAttribute('href', `/artifacts/${plan!.artifacts[0]!.id}`);
  });
});
