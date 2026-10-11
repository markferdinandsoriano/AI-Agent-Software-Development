import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { TechnicalPlanPayload, TechnicalPlanTask } from '@aico/shared';
import { approvePlanAction, rejectPlanAction } from '@/lib/actions/approvals';
import { TechnicalPlanCard } from './technical-plan-card';

vi.mock('@/lib/actions/approvals', () => ({ approvePlanAction: vi.fn(), rejectPlanAction: vi.fn() }));

let n = 0;
const id = () => `0190a000-0000-7000-8000-${(++n).toString(16).padStart(12, '0')}`;
const task = (key: string, role: TechnicalPlanTask['role'], overrides: Partial<TechnicalPlanTask> = {}): TechnicalPlanTask => ({
  taskId: id(),
  key,
  title: `Task ${key}`,
  role,
  objective: `Objective ${key}`,
  acceptanceCriteria: [`Criterion ${key}`],
  dependsOn: [],
  estimate: 'm',
  traceIds: ['US-1', 'ST-2'],
  runnable: true,
  agentName: `Agent ${key}`,
  ...overrides,
});

const payload: TechnicalPlanPayload = {
  summary: 'A web app over an API <b>bold</b>.',
  technicalPlanArtifactId: '0190a000-0000-7000-8000-0000000000f1',
  engineeringLead: { id: '0190a000-0000-7000-8000-0000000000f2', name: 'Eli Lead' },
  tasks: [
    task('design-ui', 'UI_UX'),
    task('api', 'BACKEND'),
    task('web', 'FRONTEND', { dependsOn: ['design-ui', 'api', 'missing-key'] }),
    task('security-review', 'SECURITY', { runnable: false, agentName: null }),
    task('qa', 'QA', { runnable: false, agentName: null, dependsOn: ['web'] }),
  ],
};
const project = { id: '0190a000-0000-7000-8000-0000000000f3', name: 'Spring launch', status: 'active' as const };
const base = {
  approvalId: '0190a000-0000-7000-8000-0000000000f4',
  project,
  createdAt: '2026-10-10T09:00:00.000Z',
  payload,
  spend: { spentTodayUsd: '0.123400', limitUsd: '10.00' },
  nextApprovalId: null,
};

beforeEach(() => {
  vi.mocked(approvePlanAction).mockReset();
  vi.mocked(rejectPlanAction).mockReset();
});

describe('TechnicalPlanCard (Phase 4 ux §6.2)', () => {
  it('shows the kind, the Eng Lead, its summary as text, what will run and what won’t, next steps and the cost', () => {
    const { container } = render(<TechnicalPlanCard {...base} manage headingLevel="h3" focusAfter="next-approval" />);
    const card = screen.getByRole('article', { name: 'Technical plan for “Spring launch”' });
    expect(within(card).getByText('Technical plan', { selector: 'span' })).toBeInTheDocument();
    expect(within(card).getByRole('heading', { level: 3 })).toBeInTheDocument();
    expect(within(card).getByRole('link', { name: 'Spring launch' })).toHaveAttribute('href', `/projects/${project.id}`);
    expect(card).toHaveTextContent('Proposed Oct 10, 2026, 9:00 AM UTC by Eli Lead (Engineering Team Lead)');
    expect(within(card).getByRole('region', { name: 'Engineering Team Lead’s summary for Spring launch' })).toHaveTextContent('A web app over an API <b>bold</b>.');
    expect(container.querySelector('b')).toBeNull();
    expect(within(card).getByRole('link', { name: 'Read the full technical plan' })).toHaveAttribute('href', `/artifacts/${payload.technicalPlanArtifactId}`);
    expect(card).toHaveTextContent('3 tasks will run when the technical plan is approved: 1 UI/UX, 1 frontend and 1 backend.');
    expect(card).toHaveTextContent('Task web· Frontend Developer· Agent web· Estimate: M');
    expect(card).toHaveTextContent('After: “Task design-ui”, “Task api”, missing-key');
    expect(card).toHaveTextContent('Traces to: US-1, ST-2');
    const wont = within(card).getByText('2 tasks won’t run now').closest('details')!;
    expect(wont).not.toHaveAttribute('open');
    expect(wont).toHaveTextContent('Task security-review · Security Engineer · runs in Phase 5');
    expect(card).not.toHaveTextContent('Tasks that depend on a Phase 5 task');
    expect(within(card).getByRole('heading', { name: 'What happens next' })).toBeInTheDocument();
    expect(within(card).getAllByRole('listitem').at(-1)).toHaveTextContent('No person reviews the code first; security and QA review arrive in Phase 5.');
    expect(card).toHaveTextContent(
      'Approving starts paid runs for the UI/UX, frontend and backend agents. Coding runs take longer and usually cost more than planning runs',
    );
    expect(card).toHaveTextContent('Today: $0.123400 of $10.00 organization limit.');
    expect(within(card).getByRole('button', { name: 'Approve technical plan for “Spring launch”' })).toHaveTextContent('Approve technical plan');
    expect(within(card).getByRole('button', { name: 'Reject technical plan for “Spring launch”…' })).toHaveTextContent('Reject…');
  });

  it('shows no buttons to a viewer, with the explanation instead', () => {
    render(<TechnicalPlanCard {...base} manage={false} headingLevel="h3" focusAfter="next-approval" />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    expect(screen.getByText('An owner or admin can approve or reject this technical plan.')).toBeInTheDocument();
  });

  it('on the project page: an h2 with the plain name, a paused note, and focus on the Tasks heading after approving', async () => {
    vi.mocked(approvePlanAction).mockResolvedValue({ status: 'success', message: '', announced: true });
    render(
      <>
        <TechnicalPlanCard {...base} createdAt={null} project={{ ...project, status: 'paused' }} manage headingLevel="h2" focusAfter="tasks" />
        <h2 id="tasks-heading" tabIndex={-1}>
          Tasks
        </h2>
      </>,
    );
    const card = screen.getByRole('article', { name: 'Technical plan for “Spring launch”' });
    expect(within(card).getByRole('heading', { level: 2 })).toBeInTheDocument();
    expect(within(card).queryByRole('link', { name: 'Spring launch' })).not.toBeInTheDocument();
    expect(within(card).getByRole('heading', { level: 3, name: 'What will run' })).toBeInTheDocument();
    expect(card).toHaveTextContent('Proposed by Eli Lead (Engineering Team Lead)');
    expect(within(card).getByRole('note')).toHaveTextContent('This project is paused. Approved tasks wait until it’s resumed.');
    await userEvent.setup().click(within(card).getByRole('button', { name: /^Approve technical plan/ }));
    const data = vi.mocked(approvePlanAction).mock.calls[0]![1] as FormData;
    expect(data.get('kind')).toBe('technical_plan');
    await waitFor(() => expect(screen.getByRole('heading', { name: 'Tasks' })).toHaveFocus());
  });

  it('asks for a reason before rejecting, naming the engineering tasks it cancels', async () => {
    render(<TechnicalPlanCard {...base} manage headingLevel="h3" focusAfter="next-approval" />);
    await userEvent.setup().click(screen.getByRole('button', { name: /^Reject technical plan/ }));
    const dialog = screen.getByRole('dialog', { name: 'Reject the technical plan for “Spring launch”?' });
    expect(dialog).toHaveTextContent(
      'Its 3 engineering tasks are cancelled and won’t run. No code is written, and the project finishes with its planning documents as the record. You can’t undo this.',
    );
    expect(within(dialog).getByLabelText(/^Reason/)).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: 'Reject technical plan' })).toBeInTheDocument();
    expect(within(dialog).getByRole('button', { name: 'Keep reviewing' })).toBeInTheDocument();
  });

  it('names only the roles that run, and the Phase 5 dependency line', () => {
    const backendOnly: TechnicalPlanPayload = {
      ...payload,
      tasks: [task('api', 'BACKEND'), task('qa', 'QA', { runnable: false }), task('docs', 'FRONTEND', { dependsOn: ['qa'], runnable: true })],
    };
    render(<TechnicalPlanCard {...base} payload={backendOnly} spend={null} manage={false} headingLevel="h3" focusAfter="next-approval" />);
    expect(screen.getByText(/^Approving starts paid runs for the frontend and backend agents\./)).toBeInTheDocument();
    expect(screen.queryByText(/design spec/)).not.toBeInTheDocument();
    expect(screen.getByText('Tasks that depend on a Phase 5 task wait for it and don’t run in this phase.')).toBeInTheDocument();
  });
});
