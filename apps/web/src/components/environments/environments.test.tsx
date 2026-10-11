import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cancelDeploymentAction, requestDeploymentAction } from '@/lib/actions/deployments';
import { capacityView } from '@/lib/environments/format';
import { environmentDetail, environmentSummary, releaseRef, deployment } from '../../../test/release-fixtures';
import { EnvironmentAddress } from '../releases/parts';
import { LoopbackWarning, localhostHref } from '../releases/loopback-warning';
import { CancelRequestButton, DeployDialog, RollbackDialog, StopDialog } from './action-dialogs';
import { CurrentOperation, DeploymentHistory } from './environment-detail';
import { EnvironmentCard } from './environment-card';
import { CapacityNotice, FreezeNotice } from './notices';

vi.mock('@/lib/actions/deployments', () => ({ requestDeploymentAction: vi.fn(), cancelDeploymentAction: vi.fn(), createReleaseAction: vi.fn() }));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: vi.fn(), replace: vi.fn() }), usePathname: () => '/environments', useSearchParams: () => new URLSearchParams() }));

const view = capacityView({ available: true, organizationRunning: 2, organizationMax: 6 });
const cardProps = {
  memberRole: 'ADMIN' as const,
  approverRole: 'ADMIN' as const,
  capacity: view,
  freeze: { active: false, reason: null },
  windows: [],
  nextWindowStart: '2026-10-10T09:00:00.000Z',
  productionTag: null,
  autoPromote: true,
  owner: false,
};

beforeEach(() => {
  vi.mocked(requestDeploymentAction).mockReset();
  vi.mocked(cancelDeploymentAction).mockReset();
});

describe('EnvironmentAddress (Phase 6 ux §0.11)', () => {
  it('links a serving environment in a new tab with the AI-code note, from the API url only', () => {
    const url = 'http://4f1c2b0e9a8d4c7b8e6f5a4b3c2d1e0f-production.localhost:20001';
    const { unmount } = render(<EnvironmentAddress url={url} serving projectName="Beacon" environment="production" />);
    expect(screen.getByRole('link', { name: `Open Beacon production at ${url} (opens in a new tab, runs AI-written code)` })).toHaveAttribute('href', url);
    unmount();
    // A payload snapshot written before per-environment host names still renders as given.
    render(<EnvironmentAddress url="http://127.0.0.1:20001" serving projectName="Beacon" environment="production" />);
    const link = screen.getByRole('link', { name: 'Open Beacon production at http://127.0.0.1:20001 (opens in a new tab, runs AI-written code)' });
    expect(link).toHaveAttribute('href', 'http://127.0.0.1:20001');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link).toHaveAttribute('rel', 'noopener noreferrer');
    expect(screen.getByText('Runs AI-written code; reachable only from this computer.')).toBeInTheDocument();
  });

  it('accepts a per-environment localhost host name, shows a stopped address as text, and never links anything else', () => {
    const { rerender } = render(<EnvironmentAddress url="http://beacon-staging.localhost:20002" serving projectName="Beacon" environment="staging" />);
    expect(screen.getByRole('link')).toHaveAttribute('href', 'http://beacon-staging.localhost:20002');
    rerender(<EnvironmentAddress url="http://127.0.0.1:20001" serving={false} projectName="Beacon" environment="staging" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('(not serving)')).toBeInTheDocument();
    rerender(<EnvironmentAddress url="https://evil.example" serving projectName="Beacon" environment="staging" />);
    expect(screen.queryByRole('link')).not.toBeInTheDocument();
    expect(screen.getByText('Address: assigned on the first deploy')).toBeInTheDocument();
  });
});

describe('LoopbackWarning (§3)', () => {
  const original = window.location;
  afterEach(() => Object.defineProperty(window, 'location', { value: original, configurable: true }));

  const at = (href: string) => Object.defineProperty(window, 'location', { value: new URL(href), configurable: true });

  it('warns on 127.0.0.1 when an environment on the page is served from 127.0.0.1 too, and links the same page on localhost', () => {
    at('http://127.0.0.1:3100/environments?projectId=x#a');
    render(<LoopbackWarning urls={[null, 'http://127.0.0.1:20001']} />);
    const note = screen.getByRole('note');
    expect(note).toHaveTextContent('Open this dashboard at localhost, not 127.0.0.1');
    expect(note).not.toHaveAttribute('aria-live');
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Open this page on localhost' })).toHaveAttribute('href', 'http://localhost:3100/environments?projectId=x#a');
  });

  it('stays away when environments have their own host names (ux §3 decision), on localhost, or without an environment link', () => {
    at('http://127.0.0.1:3100/environments');
    const { rerender } = render(<LoopbackWarning urls={['http://beacon-staging.localhost:20001']} />);
    expect(screen.queryByText(/Open this dashboard at localhost/)).not.toBeInTheDocument();
    rerender(<LoopbackWarning urls={[]} />);
    expect(screen.queryByText(/Open this dashboard at localhost/)).not.toBeInTheDocument();
    at('http://localhost:3100/environments');
    rerender(<LoopbackWarning urls={['http://127.0.0.1:20001']} />);
    expect(screen.queryByText(/Open this dashboard at localhost/)).not.toBeInTheDocument();
    expect(localhostHref({ href: 'http://[::1]:3100/x' })).toBe('http://localhost:3100/x');
  });
});

describe('EnvironmentCard (§7)', () => {
  it('shows status and health as two words, the release, and only emergency actions for an admin', () => {
    const env = environmentSummary({ name: 'production', previousRelease: releaseRef({ tag: 'v0.0.9' }), currentRelease: releaseRef({ tag: 'v0.1.0' }) });
    render(<EnvironmentCard {...cardProps} env={env} />);
    expect(screen.getByRole('heading', { name: 'Production' })).toBeInTheDocument();
    expect(screen.getByText('Running')).toBeInTheDocument();
    expect(screen.getByText('Healthy')).toBeInTheDocument();
    expect(screen.getByText('Serving v0.1.0 and answering health checks.')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /Roll back to v0.0.9/ })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Stop/ })).toBeInTheDocument();
    expect(screen.queryByRole('button', { name: /Deploy/ })).not.toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Details and history: Beacon production' })).toHaveAttribute('href', `/environments/${env.id}`);
  });

  it('gives a viewer no action, and says why a stopped card can’t start without a slot', () => {
    const stopped = environmentSummary({ status: 'stopped', desiredState: 'stopped' });
    const { rerender } = render(<EnvironmentCard {...cardProps} memberRole="VIEWER" env={stopped} />);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
    rerender(<EnvironmentCard {...cardProps} env={stopped} capacity={capacityView({ available: false, organizationRunning: 6, organizationMax: 6 })} />);
    expect(screen.getByText('Start: not available. No free environment slot.')).toBeInTheDocument();
  });

  it('never presents the automatic staging stop as a failure (REQ-130)', () => {
    const env = environmentSummary({ status: 'stopped', desiredState: 'stopped', lastDeployment: { id: 'd', action: 'stop', trigger: 'release_pipeline', status: 'succeeded', createdAt: '2026-10-10T09:00:00.000Z', finishedAt: null } });
    render(<EnvironmentCard {...cardProps} env={env} productionTag="v0.1.0" />);
    expect(screen.getByText(/Stopped automatically when v0.1.0 went to production/)).toBeInTheDocument();
    expect(screen.getByText('Stopped')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: /^Start/ })).toBeInTheDocument();
  });

  it('replaces the actions while an operation is in progress', () => {
    const env = environmentSummary({ activeDeployment: { id: 'd', action: 'deploy', status: 'running', notBefore: null, approvalId: null } });
    render(<EnvironmentCard {...cardProps} env={env} />);
    expect(screen.getByText('An operation is in progress.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('notices (§6)', () => {
  it('lists this organization’s running environments, staging first, when no slot is free', () => {
    const running = [environmentSummary({ name: 'production' }), environmentSummary({ name: 'staging' })];
    render(<CapacityNotice view={capacityView({ available: false, organizationRunning: 6, organizationMax: 6 })} running={running} manage />);
    expect(screen.getByText('No free environment slot (6 of 6 for this organization in use)')).toBeInTheDocument();
    expect(screen.getByText(/This organization already runs as many environments as it may\. New deploys and starts wait/)).toBeInTheDocument();
    const links = screen.getAllByRole('link');
    expect(links.map((l) => l.textContent)).toEqual(['Beacon · Staging', 'Beacon · Production']);
  });

  it('shows the freeze reason as text, with the owner’s link', () => {
    render(<FreezeNotice freeze={{ active: true, reason: '<b>Launch</b>' }} owner />);
    expect(screen.getByText('“<b>Launch</b>”')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Lift the freeze' })).toHaveAttribute('href', '/settings/release#freeze-heading');
  });
});

describe('action dialogs (§9.5)', () => {
  const target = { fields: { environmentId: 'e', projectId: 'p', environment: 'production', approverRole: 'ADMIN' }, focusAfterId: 'operation-heading' };

  it('opens roll back with focus on the optional reason, and closes on success', async () => {
    vi.mocked(requestDeploymentAction).mockResolvedValue({ status: 'success', message: 'Roll back requested: queued.', announced: true });
    const user = userEvent.setup();
    render(<RollbackDialog target={target} projectName="Beacon" environment="production" currentTag="v0.1.0" previousTag="v0.0.9" />);
    await user.click(screen.getByRole('button', { name: /Roll back to v0.0.9/ }));
    const dialog = screen.getByRole('dialog', { name: 'Roll back Beacon production to v0.0.9?' });
    expect(within(dialog).getByLabelText('Reason (optional)')).toHaveFocus();
    expect(within(dialog).getByRole('button', { name: 'Keep v0.1.0' })).toBeInTheDocument();
    await user.click(within(dialog).getByRole('button', { name: 'Roll back to v0.0.9' }));
    expect(requestDeploymentAction).toHaveBeenCalled();
    const sent = vi.mocked(requestDeploymentAction).mock.calls[0]![1] as FormData;
    expect(sent.get('action')).toBe('rollback');
    expect(sent.get('environmentId')).toBe('e');
    expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  });

  it('puts focus on the dismiss button for stop, whose submit is destructive', async () => {
    const user = userEvent.setup();
    render(<StopDialog target={target} projectName="Beacon" environment="production" currentTag="v0.1.0" />);
    await user.click(screen.getByRole('button', { name: /^Stop/ }));
    expect(screen.getByRole('button', { name: 'Keep it running' })).toHaveFocus();
    expect(screen.getByRole('dialog')).toHaveTextContent('its address refuses connections until someone starts it');
    expect(screen.getByText(/Anyone using the production app loses it/)).toBeInTheDocument();
  });

  it('keeps the error and the typed reason in the dialog', async () => {
    vi.mocked(requestDeploymentAction).mockResolvedValue({ status: 'error', message: 'No free environment slot: this organization already runs 3 environments, its limit. Stop one, then try again.', fieldErrors: {}, values: {}, link: { href: '/environments', label: 'See running environments' } });
    const user = userEvent.setup();
    render(<RollbackDialog target={target} projectName="Beacon" environment="production" currentTag="v0.1.0" previousTag="v0.0.9" />);
    await user.click(screen.getByRole('button', { name: /Roll back to v0.0.9/ }));
    await user.type(screen.getByLabelText('Reason (optional)'), 'Broken');
    await user.click(screen.getByRole('button', { name: 'Roll back to v0.0.9' }));
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('No free environment slot'));
    expect(screen.getByRole('link', { name: 'See running environments' })).toBeInTheDocument();
    expect(screen.getByLabelText('Reason (optional)')).toHaveValue('Broken');
  });

  it('deploys with no default release; the submit names the choice and production requires a reason', async () => {
    const user = userEvent.setup();
    render(
      <DeployDialog
        projectId="p"
        projectName="Beacon"
        approverRole="ADMIN"
        focusAfterId="operation-heading"
        targets={[
          {
            name: 'production',
            environmentId: 'e',
            currentTag: 'v0.1.0',
            notes: <p>What happens</p>,
            options: [
              { id: 'r2', tag: 'v0.2.0-rc.1', statusWord: 'verified', date: 'Oct 10', commitShort: 'abc1234', verdictWord: 'passed', current: false },
              { id: 'r1', tag: 'v0.1.0', statusWord: 'released', date: 'Oct 9', commitShort: 'def5678', verdictWord: 'passed', current: true },
            ],
          },
        ]}
      />,
    );
    await user.click(screen.getByRole('button', { name: /Deploy a release/ }));
    const select = screen.getByLabelText(/Release/);
    expect(select).toHaveFocus();
    expect(select).toHaveValue('');
    expect(screen.getByRole('option', { name: /v0.1.0 · released · Oct 9 \(running now\)/ })).toBeDisabled();
    expect(screen.getByRole('button', { name: 'Deploy' })).toBeInTheDocument();
    await user.selectOptions(select, 'r2');
    expect(screen.getByRole('button', { name: 'Deploy v0.2.0-rc.1' })).toBeInTheDocument();
    expect(screen.getByText(/Commit/)).toHaveTextContent('Commit abc1234 · verdict passed · cut Oct 10');
    expect(screen.getByLabelText(/^Reason/)).toBeRequired();
    expect(select).toHaveFocus();
  });

  it('cancels a pending request without a dialog', async () => {
    vi.mocked(cancelDeploymentAction).mockResolvedValue({ status: 'success', message: 'Request cancelled.', announced: true });
    const user = userEvent.setup();
    render(<CancelRequestButton deploymentId="d" environmentId="e" projectId="p" subject="deploy v0.2.0" />);
    await user.click(screen.getByRole('button', { name: 'Cancel request: deploy v0.2.0' }));
    expect(cancelDeploymentAction).toHaveBeenCalled();
  });
});

describe('environment detail sections (§9.3, §9.6)', () => {
  it('says what an awaiting request waits for, links the decision and offers Cancel request', () => {
    const env = environmentDetail({ name: 'production', approverRole: 'OWNER' });
    const pending = deployment({ environmentName: 'production', status: 'awaiting_approval', trigger: 'manual', requestedBy: { id: 'u', name: 'Ada' }, approvalId: 'a', reason: 'Ship it', release: releaseRef({ tag: 'v0.2.0' }) });
    render(<CurrentOperation env={env} deployment={pending} manage freezeReason={null} />);
    expect(screen.getByText(/Waiting for an owner to approve deploying/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Go to the decision' })).toHaveAttribute('href', '/approvals#approval-a');
    expect(screen.getByRole('button', { name: 'Cancel request: deploy v0.2.0' })).toBeInTheDocument();
  });

  it('lists the steps of a running operation and offers no cancel', () => {
    const env = environmentDetail({ name: 'staging' });
    const running = deployment({ status: 'running', phase: 'probes' });
    render(<CurrentOperation env={env} deployment={running} manage freezeReason={null} />);
    const steps = screen.getByRole('list', { name: 'Steps' });
    expect(within(steps).getAllByRole('listitem').map((li) => li.textContent)).toEqual([
      'Starting the new version — Done',
      'Health check — Done',
      'Platform checks — In progress',
      'Smoke tests — Not started',
      'Switching traffic — Not started',
      'Stopping the old version — Not started',
    ]);
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('hides reasons from viewers as “Hidden” in the history', () => {
    const env = environmentDetail({ deployments: [deployment({ reason: null, trigger: 'manual', requestedBy: { id: 'u', name: 'Ada' } })] });
    render(<DeploymentHistory env={env} memberRole="VIEWER" cursor={undefined} />);
    expect(screen.getByRole('region', { name: 'Deployment history of Beacon staging' })).toBeInTheDocument();
    expect(screen.getByText('Hidden')).toBeInTheDocument();
    expect(screen.getByText('hidden from viewers')).toBeInTheDocument();
    expect(screen.getAllByRole('link', { name: /Download log/ })[0]).toHaveAttribute('href', expect.stringContaining('/api/deployments/'));
  });
});
