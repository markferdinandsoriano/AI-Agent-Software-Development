import { render, screen, within } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import type { Handoff, ProjectAgentRef } from '@aico/shared';
import { HandoffTimeline } from './handoff-timeline';

let n = 0;
const uuid = () => `0190a000-0000-7000-8000-${(++n).toString(16).padStart(12, '0')}`;
const projectId = uuid();
const agent = (name: string, role: ProjectAgentRef['role']): ProjectAgentRef => ({ id: uuid(), name, role, archived: false, enabled: true, suspended: false });
const ceo = agent('Ada', 'CEO');
const ba = agent('Brook', 'BUSINESS_ANALYST');
const el = agent('Eli', 'ENGINEERING_LEAD');
const reqRef = { id: uuid(), kind: 'requirements' as const, version: 1, title: 'Specify requirements' };

const entry = (overrides: Partial<Handoff> & { title: string }): Handoff => {
  const { title, ...rest } = overrides;
  return {
    task: { id: uuid(), parentTaskId: null, title, status: 'succeeded', blockedReason: null, delegationKey: null, createdAt: '2026-10-10T09:00:00.000Z' },
    from: { kind: 'agent', role: 'CEO', agent: ceo, user: null },
    to: { role: 'BUSINESS_ANALYST', agent: ba },
    objective: 'Do the work.',
    artifactsIn: [],
    latestRun: null,
    artifactsOut: [],
    ...rest,
  };
};

function chain(): Handoff[] {
  const root = entry({
    title: 'Spring launch',
    from: { kind: 'owner', role: null, agent: null, user: { id: uuid(), name: 'Olive Owner' } },
    to: { role: 'CEO', agent: ceo },
    objective: 'Plan a spring launch <b>now</b>.',
  });
  const baEntry = entry({ title: 'Specify requirements', artifactsOut: [reqRef], latestRun: { id: uuid(), attempt: 1, status: 'succeeded' } });
  baEntry.task.parentTaskId = root.task.id;
  const elEntry = entry({ title: 'Write the technical plan', to: { role: 'ENGINEERING_LEAD', agent: el }, artifactsIn: [reqRef], latestRun: { id: uuid(), attempt: 1, status: 'running' } });
  elEntry.task.status = 'running';
  const fe = entry({ title: 'Build the web app', to: { role: 'FRONTEND', agent: null } });
  fe.task.status = 'blocked';
  fe.task.blockedReason = 'role_not_runnable_until_phase_4';
  const eng = (title: string, role: 'BACKEND' | 'QA') => {
    const e = entry({ title, from: { kind: 'agent', role: 'ENGINEERING_LEAD', agent: el, user: null }, to: { role, agent: null } });
    e.task.parentTaskId = elEntry.task.id;
    e.task.status = 'blocked';
    e.task.blockedReason = role === 'QA' ? 'role_not_runnable_until_phase_5' : 'role_not_runnable_until_phase_4';
    return e;
  };
  return [root, baEntry, elEntry, fe, eng('Build the API', 'BACKEND'), eng('Test the release', 'QA')];
}

describe('HandoffTimeline', () => {
  it('lists handoffs in order as named entries with from → to, objective, documents and a task link', () => {
    const items = chain();
    render(<HandoffTimeline projectId={projectId} projectName="Spring launch" items={items} />);
    const list = screen.getByRole('list', { name: 'Handoffs for Spring launch' });
    const entries = within(list).getAllByRole('article');
    expect(entries.map((e) => e.getAttribute('aria-labelledby') && within(e).getByRole('heading', { level: 3 }).textContent)).toEqual([
      'Spring launch',
      'Specify requirements',
      'Write the technical plan',
      'Build the web app',
    ]);
    const [root, baEntry, elEntry, fe] = entries;
    expect(root).toHaveTextContent('Olive Owner → to Ada (CEO)');
    expect(within(root!).getByText('The brief')).toBeInTheDocument();
    expect(within(root!).getByText('Plan a spring launch <b>now</b>.')).toBeInTheDocument();
    expect(baEntry).toHaveTextContent('Ada (CEO) → to Brook (Business Analyst)');
    expect(within(baEntry!).getByText('What was asked')).toBeInTheDocument();
    expect(within(baEntry!).getByRole('link', { name: 'Requirements, version 1' })).toHaveAttribute('href', `/artifacts/${reqRef.id}`);
    expect(within(baEntry!).getByText('Produced:')).toBeInTheDocument();
    expect(within(baEntry!).queryByText('Latest run:')).not.toBeInTheDocument();
    expect(within(elEntry!).getByText('Received:')).toBeInTheDocument();
    expect(within(elEntry!).getByText('Latest run:')).toBeInTheDocument();
    expect(fe).toHaveTextContent('Frontend Developer (no agent yet)');
    expect(within(fe!).getByText('Recorded before its role could run')).toBeInTheDocument();
    expect(within(baEntry!).getByRole('link', { name: 'View task: “Specify requirements”' })).toHaveAttribute(
      'href',
      `/projects/${projectId}#task-${items[1]!.task.id}`,
    );
    expect(document.getElementById(`handoff-${items[1]!.task.id}`)).toHaveAttribute('tabindex', '-1');
  });

  it('groups the Eng Lead’s engineering tasks into one closed disclosure after its entry', () => {
    const items = chain();
    render(<HandoffTimeline projectId={projectId} projectName="Spring launch" items={items} />);
    const summary = screen.getByText('2 engineering tasks handed off, 1 for roles that run in Phase 5');
    const details = summary.closest('details')!;
    expect(details).not.toHaveAttribute('open');
    const rows = within(details).getByRole('list', { name: 'Engineering tasks from Eli' });
    expect(within(rows).getAllByRole('listitem')).toHaveLength(2);
    expect(within(rows).getByText('Build the API')).toBeInTheDocument();
    expect(within(rows).getByText('Runs in Phase 5')).toBeInTheDocument();
    expect(within(rows).getByRole('link', { name: 'View task: “Build the API”' })).toHaveTextContent(/^View task/);
    expect(document.getElementById(`handoff-${items[5]!.task.id}`)).toBeInTheDocument();
    const order = Array.from(document.querySelectorAll('[id^="handoff-"]')).map((el) => el.id).filter((id) => !id.endsWith('-title'));
    expect(order.indexOf(`handoff-${items[4]!.task.id}`)).toBe(order.indexOf(`handoff-${items[2]!.task.id}`) + 1);
  });
});
