import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ProjectTask } from '@aico/shared';
import { project, task } from '../../../test/project-fixtures';
import { NoReleasePanel, showsNoReleasePanel } from './no-release-panel';
import { TaskTree } from './task-tree';

vi.mock('@/lib/actions/deployments', () => ({ createReleaseAction: vi.fn() }));
vi.mock('@/lib/actions/controls', () => ({ retryTaskAction: vi.fn() }));

const lead = task({ title: 'Plan the code', assigneeRole: 'ENGINEERING_LEAD', status: 'succeeded' });
const api = task({ title: 'Build the API', assigneeRole: 'BACKEND', parentTaskId: lead.id, status: 'succeeded', parentRole: 'ENGINEERING_LEAD' });
const repository = { id: 'r0000000-0000-7000-8000-000000000000', name: 'beacon', provider: 'local' as const, status: 'ready' as const, origin: 'created' as const, targetBranch: 'main', githubOwner: null };

describe('NoReleasePanel (Phase 6 ux §11.3)', () => {
  it('shows for a finished project without a release task, with Create release when the preconditions hold', () => {
    const p = project({ status: 'completed', tasks: [lead, api], repository });
    expect(showsNoReleasePanel(p)).toBe(true);
    render(<NoReleasePanel project={p} manage owner={false} releasesEnabled />);
    expect(screen.getByRole('heading', { name: 'Release' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Create release' })).toBeInTheDocument();
    expect(screen.getByText(/The project reopens until the release finishes/)).toBeInTheDocument();
  });

  it('says which precondition fails instead of a button that would fail', () => {
    const failed = { ...api, status: 'failed' as const };
    const { rerender } = render(<NoReleasePanel project={project({ status: 'failed', tasks: [lead, failed], repository })} manage owner releasesEnabled />);
    expect(screen.getByText(/Every engineering task must succeed first/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: '“Build the API”' })).toBeInTheDocument();
    rerender(<NoReleasePanel project={project({ status: 'completed', tasks: [lead, api], repository })} manage owner releasesEnabled={false} />);
    expect(screen.getByRole('link', { name: 'Turn releases on' })).toHaveAttribute('href', '/settings/release');
    rerender(<NoReleasePanel project={project({ status: 'completed', tasks: [lead, api], repository: null })} manage owner releasesEnabled />);
    expect(screen.getByText(/A release needs the project’s repository/)).toBeInTheDocument();
    rerender(<NoReleasePanel project={project({ status: 'completed', tasks: [lead, api], repository })} manage={false} owner={false} releasesEnabled />);
    expect(screen.getByText('An owner or admin can create a release.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('is absent once a release task exists', () => {
    expect(showsNoReleasePanel(project({ status: 'completed', releaseTaskId: lead.id, tasks: [lead] }))).toBe(false);
  });
});

describe('Release block in the task tree (§11.1–11.2)', () => {
  it('renders the release task last in the engineering group with its fix tasks inside it', () => {
    const ceo = task({ title: 'Launch', status: 'succeeded' });
    const leadUnder = { ...lead, parentTaskId: ceo.id };
    const apiUnder: ProjectTask = { ...api, parentTaskId: leadUnder.id };
    const release = task({
      title: 'Release the project',
      kind: 'release',
      assigneeRole: 'ENGINEERING_LEAD',
      parentTaskId: leadUnder.id,
      status: 'running',
      release: { releaseId: 'rel', version: '0.1.0', candidate: 2, tag: 'v0.1.0-rc.2', status: 'verifying', phase: 'reviewing', verdict: null, fixRound: 1, environments: [], waitingFor: null },
    });
    const fix = task({ title: 'Fix the smoke test', assigneeRole: 'BACKEND', parentTaskId: leadUnder.id, delegationKey: 'release-fix-1-backend', status: 'succeeded', parentRole: 'ENGINEERING_LEAD' });
    render(<TaskTree project={project({ tasks: [ceo, leadUnder, apiUnder, release, fix] })} manage />);
    const items = screen.getAllByRole('heading', { level: 3 }).map((h) => h.textContent);
    expect(items.indexOf('Release the project')).toBeGreaterThan(items.indexOf('Build the API'));
    expect(screen.getByRole('heading', { name: 'Fix round 1 (1 task)' })).toBeInTheDocument();
    expect(screen.getByText('Release')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'v0.1.0-rc.2' })).toHaveAttribute('href', '/releases/rel');
    expect(screen.getByText(/Running — Security and QA reviews on v0.1.0-rc.2/)).toBeInTheDocument();
  });
});
