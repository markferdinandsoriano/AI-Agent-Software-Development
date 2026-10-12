import { render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectDetail } from '@aico/shared';
import { engineeringProject, project, task } from '../../../test/project-fixtures';
import { StatusBanner } from './status-banner';
import { TaskTree } from './task-tree';

vi.mock('@/lib/actions/controls', () => ({ retryTaskAction: vi.fn() }));

const engineering = (_detail: ProjectDetail) => screen.getByRole('list', { name: 'Engineering tasks from Eli Lead' });

describe('Engineering tasks on the project page (Phase 4 ux §7.2)', () => {
  it('counts what runs in this phase and links the repository', () => {
    const detail = engineeringProject();
    render(<TaskTree project={detail} manage />);
    expect(screen.getByText(/^6 engineering tasks proposed in the technical plan: 2 recorded before their roles could run\./)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Repository' })).toHaveAttribute('href', `/repositories/${detail.repositoryId}`);
    expect(screen.getByRole('heading', { level: 2, name: 'Tasks' })).toHaveAttribute('tabindex', '-1');
  });

  it('shows a running coding task’s branch, pull request, checks and merge state', () => {
    const detail = engineeringProject();
    render(<TaskTree project={detail} manage />);
    const web = within(engineering(detail)).getByRole('article', { name: 'Build the web pages' });
    expect(web).toHaveTextContent('Running — attempt 1 of 3.');
    expect(web).toHaveTextContent('Branch: task/web-1');
    const pr = detail.tasks[4]!.latestPullRequest!;
    expect(within(web).getByRole('link', { name: 'Pull request #3 for “Build the web pages”' })).toHaveAttribute('href', `/pull-requests/${pr.id}`);
    expect(web).toHaveTextContent('Checks running (1 of 3 done)');
    expect(web).toHaveTextContent('Merge: Checks running');
  });

  it('shows “Not run” for checks a cancelled task’s closed pull request never finished', () => {
    const base = engineeringProject();
    const tasks = base.tasks.map((t) =>
      t.title === 'Build the web pages' && t.latestPullRequest
        ? {
            ...t,
            status: 'cancelled' as const,
            latestPullRequest: { ...t.latestPullRequest, status: 'closed' as const, closedReason: 'cancelled' as const, mergeState: 'closed_cancelled' as const, checkSummary: { ...t.latestPullRequest.checkSummary, state: 'not_run' as const } },
          }
        : t,
    );
    render(<TaskTree project={{ ...base, tasks }} manage />);
    const web = within(screen.getByRole('list', { name: 'Engineering tasks from Eli Lead' })).getByRole('article', { name: 'Build the web pages' });
    expect(web).toHaveTextContent('Not run. Checks did not finish before this pull request was merged or closed.');
    expect(web).not.toHaveTextContent('Checks incomplete');
    expect(web).toHaveTextContent('Merge: Closed: project cancelled');
  });

  it('shows a merged task with its earlier attempt, code change, run history and the conflict explained', () => {
    const detail = engineeringProject();
    render(<TaskTree project={detail} manage />);
    const api = within(engineering(detail)).getByRole('article', { name: 'Build the briefs API' });
    expect(api).toHaveTextContent('Merged into main.');
    expect(api).toHaveTextContent('Merge: Merged');
    expect(api).toHaveTextContent('Checks passed');
    expect(within(api).getByRole('link', { name: '#1 (closed)' })).toHaveAttribute('href', `/pull-requests/${detail.tasks[3]!.earlierPullRequests[0]!.id}`);
    expect(within(api).getByRole('link', { name: 'Code change, version 1, for “Build the briefs API”' })).toBeInTheDocument();
    expect(within(api).getByText('Runs (2)')).toBeInTheDocument();
    expect(api).toHaveTextContent(
      'Why it failed: The change conflicted with work merged into main while this task ran, so its pull request was closed. Details: The change conflicted.',
    );
    expect(within(api).getByRole('button', { name: 'Output' })).toBeInTheDocument();
    const design = within(engineering(detail)).getByRole('article', { name: 'Design the pages' });
    expect(within(design).getByRole('link', { name: 'Design spec, version 1, for “Design the pages”' })).toBeInTheDocument();
    expect(design).not.toHaveTextContent('Merged into main.');
  });

  it('offers Retry to tasks recorded before their roles could run, and explains a task that waits on one (Phase 5 ux §10)', () => {
    const detail = engineeringProject();
    render(<TaskTree project={detail} manage />);
    const list = engineering(detail);
    const qa = within(list).getByRole('article', { name: 'Test the release' });
    expect(qa).toHaveTextContent(
      'This task was recorded before QA Engineer agents could run. They run now: retry it to run it with an available QA Engineer agent. Tasks waiting on it reopen when it’s retried.',
    );
    expect(within(qa).getByRole('button', { name: 'Retry “Test the release”' })).toBeInTheDocument();
    expect(qa).not.toHaveTextContent('Phase 5');
    const docs = within(list).getByRole('article', { name: 'Write the docs' });
    expect(docs).toHaveTextContent(
      'This task waits on “Test the release”, recorded before QA Engineer agents could run. Retry “Test the release” first; this task reopens when you do.',
    );
    expect(within(docs).queryByRole('button', { name: /^Retry/ })).not.toBeInTheDocument();
  });

  it('points tasks waiting for the technical plan at the card on this page', () => {
    const base = engineeringProject();
    const approvalId = '0190a000-0000-7000-8000-00000000ffff';
    const tasks = base.tasks.map((t) => (t.title === 'Build the web pages' ? { ...t, status: 'awaiting_approval' as const, latestPullRequest: null, approvalKind: 'technical_plan' as const } : t));
    const { rerender } = render(<TaskTree project={{ ...base, tasks, pendingApprovalId: approvalId }} manage />);
    const web = screen.getByRole('article', { name: 'Build the web pages' });
    expect(web).toHaveTextContent('Waiting for the technical plan to be approved.');
    expect(within(web).getByRole('link', { name: 'Review the technical plan' })).toHaveAttribute('href', `#approval-${approvalId}`);
    rerender(<TaskTree project={{ ...base, tasks, pendingApprovalId: approvalId }} manage={false} />);
    expect(within(screen.getByRole('article', { name: 'Build the web pages' })).getByRole('link', { name: 'View the technical plan' })).toBeInTheDocument();
  });

  it('says a rejected technical plan didn’t run its tasks', () => {
    const base = engineeringProject();
    const tasks = base.tasks.map((t) => (t.title === 'Build the web pages' ? { ...t, status: 'cancelled' as const, blockedReason: 'plan_rejected' as const, latestPullRequest: null } : t));
    render(<TaskTree project={{ ...base, tasks }} manage />);
    expect(screen.getByRole('article', { name: 'Build the web pages' })).toHaveTextContent('Not run: the technical plan was rejected. See the decision');
  });
});

describe('Engineering tasks: the quality gate (Phase 5 ux §9)', () => {
  const withWeb = (overrides: Partial<ProjectDetail['tasks'][number]>, prOverrides: Record<string, unknown> = {}) => {
    const base = engineeringProject();
    const tasks = base.tasks.map((t) =>
      t.title === 'Build the web pages' && t.latestPullRequest ? { ...t, ...overrides, latestPullRequest: { ...t.latestPullRequest, ...prOverrides } } : t,
    );
    return { ...base, tasks };
  };

  it('adds the gate state and the open defects to the code line', () => {
    const detail = withWeb({}, { mergeState: 'reviewing', gateState: 'pending', openDefectCount: 0 });
    const { rerender } = render(<TaskTree project={detail} manage />);
    let web = screen.getByRole('article', { name: 'Build the web pages' });
    expect(web).toHaveTextContent('Running — attempt 1 of 3. The pull request is being reviewed.');
    expect(web).toHaveTextContent('Merge: In review·Quality gate: in progress');
    expect(web).not.toHaveTextContent('open defects');
    const awaiting = withWeb({ status: 'awaiting_approval', approvalKind: 'quality_gate' }, { mergeState: 'awaiting_decision', gateState: 'awaiting_decision', openDefectCount: 3 });
    rerender(<TaskTree project={awaiting} manage />);
    web = screen.getByRole('article', { name: 'Build the web pages' });
    const pr = awaiting.tasks[4]!.latestPullRequest!;
    expect(web).toHaveTextContent('Waiting for an owner or admin to accept or reject the quality gate of pull request #3: blocking defects remain.');
    expect(within(web).getByRole('link', { name: 'Review the decision' })).toHaveAttribute('href', `/pull-requests/${pr.id}#decision-heading`);
    expect(within(web).getByRole('link', { name: 'Quality gate: waiting for a decision' })).toHaveAttribute('href', `/pull-requests/${pr.id}#decision-heading`);
    expect(within(web).getByRole('link', { name: '3 open defects for “Build the web pages”' })).toHaveAttribute(
      'href',
      `/defects?taskId=${awaiting.tasks[4]!.id}&status=open`,
    );
    rerender(<TaskTree project={withWeb({ status: 'succeeded' }, { status: 'merged', mergeState: 'merged', gateState: 'passed', openDefectCount: 0 })} manage={false} />);
    expect(screen.getByRole('article', { name: 'Build the web pages' })).toHaveTextContent('Quality gate: passed·No open defects');
  });

  it('says a rejected quality gate failed the task, and a no-change result needs no pull request', () => {
    const rejected = withWeb({ status: 'failed', attempts: 1 }, { status: 'closed', closedReason: 'gate_rejected', mergeState: 'closed_gate_rejected', gateState: 'failed' });
    const { rerender } = render(<TaskTree project={rejected} manage />);
    expect(screen.getByRole('article', { name: 'Build the web pages' })).toHaveTextContent('An owner or admin rejected the quality gate. View the decision Failed after 1 attempt.');
    const base = engineeringProject();
    const artifactId = '0190a000-0000-7000-8000-00000000abcd';
    const tasks = base.tasks.map((t) =>
      t.title === 'Test the release'
        ? { ...t, status: 'succeeded' as const, blockedReason: null, latestPullRequest: null, artifacts: [{ id: artifactId, kind: 'code_change' as const, version: 1, title: t.title }] }
        : t,
    );
    rerender(<TaskTree project={{ ...base, tasks }} manage />);
    const qa = screen.getByRole('article', { name: 'Test the release' });
    expect(qa).toHaveTextContent('Finished without a change: the agent explained why none was needed.');
    expect(within(qa).getByRole('link', { name: 'Read why “Test the release” needed no change' })).toHaveAttribute('href', `/artifacts/${artifactId}#no-change`);
  });

  it('lists the test plan first with no estimate and no code line, and explains a missing QA agent', () => {
    const base = engineeringProject();
    const plan = base.tasks[1]!;
    const testPlan = task({
      parentTaskId: plan.id,
      parentRole: 'ENGINEERING_LEAD',
      title: 'Plan the tests',
      assigneeRole: 'QA',
      assignee: null,
      delegationKey: 'qa-test-plan',
      outputSchemaId: 'qa.test_plan',
      status: 'blocked',
      blockedReason: 'no_eligible_agent',
      estimate: null,
    });
    const detail = { ...base, tasks: [...base.tasks, testPlan] };
    render(<TaskTree project={detail} manage />);
    const first = within(engineering(detail)).getAllByRole('article')[0]!;
    expect(first).toHaveAccessibleName('Plan the tests');
    expect(first).toHaveTextContent('QA·No agent yet·Blocked·Estimate: —no estimate');
    expect(first).toHaveTextContent(
      'No QA agent was available, so the test plan couldn’t be written, and every frontend, backend, security and QA task waits on it. Register a QA agent, then retry this task: the tasks waiting on it reopen.',
    );
    expect(within(first).getByRole('link', { name: 'Register a QA agent' })).toHaveAttribute('href', '/organization/agents/new');
    expect(within(first).getByRole('button', { name: 'Retry “Plan the tests”' })).toBeInTheDocument();
    expect(first).not.toHaveTextContent('Traces to');
    expect(screen.getByText(/^6 engineering tasks proposed in the technical plan/)).toBeInTheDocument();
  });
});

describe('StatusBanner: technical plans (Phase 4 ux §7.1)', () => {
  const awaiting = () => [task({ status: 'succeeded' }), task({ status: 'awaiting_approval', approvalKind: 'technical_plan' }), task({ status: 'awaiting_approval', approvalKind: 'technical_plan' })];
  const approvalId = '0190a000-0000-7000-8000-00000000eeee';
  it('falls back to a banner when the card can’t render', () => {
    render(<StatusBanner project={project({ pendingApprovalId: approvalId, tasks: awaiting() })} manage />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Technical plan waiting for approval');
    expect(note).toHaveTextContent('The Engineering Team Lead’s plan has 2 engineering tasks ready to run. No code is written until an owner or admin approves it.');
    expect(within(note).getByRole('link', { name: 'Review the technical plan' })).toHaveAttribute('href', `/approvals#approval-${approvalId}`);
  });
  it('shows no banner when the card renders on the page', () => {
    const payload = { summary: 'S', technicalPlanArtifactId: approvalId, engineeringLead: { id: approvalId, name: 'Eli Lead' }, tasks: [] };
    const { container } = render(
      <StatusBanner project={project({ pendingApprovalId: approvalId, pendingApproval: { id: approvalId, kind: 'technical_plan', createdAt: '2026-10-10T09:00:00.000Z', payload }, tasks: awaiting() })} manage />,
    );
    expect(container).toBeEmptyDOMElement();
  });
  it('adds the technical plan to the paused banner, and merges that stay to the cancelled one', () => {
    const { rerender } = render(<StatusBanner project={project({ status: 'paused', pendingApprovalId: approvalId, tasks: awaiting() })} manage={false} />);
    expect(screen.getByRole('note')).toHaveTextContent('A technical plan is also waiting for approval; approved tasks start when the project is resumed. View the technical plan');
    rerender(<StatusBanner project={engineeringProject({ status: 'cancelled', cancelledAt: '2026-10-10T10:00:00.000Z' })} manage />);
    expect(screen.getByRole('note')).toHaveTextContent('Changes merged into main before the cancel stay there.');
  });
});
