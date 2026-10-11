import { render, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { approveProductionAction, rejectProductionAction } from '@/lib/actions/approvals';
import { productionApproval } from '../../../test/release-fixtures';
import { ProductionReleaseCard, type ProductionReleaseCardProps } from './production-release-card';

vi.mock('@/lib/actions/approvals', () => ({ approveProductionAction: vi.fn(), rejectProductionAction: vi.fn(), approvePlanAction: vi.fn(), rejectPlanAction: vi.fn() }));

const approval = productionApproval(
  {},
  {
    askedBecause: 'accepted_risk',
    defectsInScope: [
      { defectId: '0190a000-0000-7000-8000-00000000d001', source: 'release_qa_verification', severity: 'high', title: 'FR-3 is not verified', status: 'open', blocking: true, release: true },
      { defectId: '0190a000-0000-7000-8000-00000000d002', source: 'security_review', severity: 'medium', title: 'Logs <b>body</b>', status: 'accepted', blocking: true, release: false },
    ],
    defectsInScopeCount: 102,
    openBlockingReleaseDefectIds: ['0190a000-0000-7000-8000-00000000d001'],
  },
);

const props = (overrides: Partial<ProductionReleaseCardProps> = {}): ProductionReleaseCardProps => ({
  approvalId: approval.id,
  project: approval.project,
  createdAt: approval.createdAt,
  payload: approval.payload,
  decisionBlockedReason: null,
  role: 'ADMIN',
  userId: 'me',
  nextApprovalId: null,
  placement: 'approvals',
  freeze: { active: false, reason: null },
  windows: [],
  nextWindowStart: '2026-10-10T09:00:00.000Z',
  currentProductionTag: 'v0.0.9',
  ...overrides,
});

beforeEach(() => {
  vi.mocked(approveProductionAction).mockReset();
  vi.mocked(rejectProductionAction).mockReset();
});

describe('ProductionReleaseCard (Phase 6 ux §10)', () => {
  it('says why it asks, the system verdict, the verification and the defects in scope before any button', () => {
    render(<ProductionReleaseCard {...props()} />);
    expect(screen.getByText('Production release')).toBeInTheDocument();
    expect(screen.getByRole('heading', { name: 'Production release 0.1.0 (candidate 2) of “Beacon”' })).toBeInTheDocument();
    expect(screen.getByText('Approval is needed because')).toBeInTheDocument();
    expect(screen.getByText('Decided by the system from the checks and the review findings, not by the agents.')).toBeInTheDocument();
    expect(screen.getByText('QA release verification: changes requested')).toBeInTheDocument();
    expect(screen.getByText('Still open and blocking (1)')).toBeInTheDocument();
    expect(screen.getByText('Accepted earlier (1)')).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'Logs <b>body</b>' })).toBeInTheDocument();
    expect(screen.getByRole('link', { name: 'and 100 more defects in scope of v0.1.0-rc.2' })).toHaveAttribute('href', `/defects?releaseId=${approval.payload.releaseId}`);
    expect(screen.getByText(/goes back to v0.0.9 automatically/)).toBeInTheDocument();
    expect(screen.getByRole('link', { name: /Report \(verification stage\)/ })).toHaveAttribute('href', `/api/releases/${approval.payload.releaseId}/report?format=md&version=1`);
    expect(screen.getByRole('button', { name: 'Approve and deploy v0.1.0-rc.2 of “Beacon” to production…' })).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'Reject v0.1.0-rc.2 of “Beacon” for production…' })).toBeInTheDocument();
  });

  it('requires a reason to approve when blocking defects are accepted, and sends accepts=1', async () => {
    vi.mocked(approveProductionAction).mockResolvedValue({ status: 'success', message: '', announced: true });
    const user = userEvent.setup();
    render(<ProductionReleaseCard {...props()} />);
    await user.click(screen.getByRole('button', { name: /Approve and deploy/ }));
    const dialog = screen.getByRole('dialog', { name: 'Accept 1 blocking defect and deploy v0.1.0-rc.2 to production?' });
    const reason = within(dialog).getByLabelText(/^Reason/);
    expect(reason).toHaveFocus();
    expect(reason).toBeRequired();
    await user.type(reason, 'Known gap');
    await user.click(within(dialog).getByRole('button', { name: 'Approve and deploy' }));
    const data = vi.mocked(approveProductionAction).mock.calls[0]![1] as FormData;
    expect(data.get('accepts')).toBe('1');
    expect(data.get('reason')).toBe('Known gap');
  });

  it('makes the approve reason optional without blocking defects', async () => {
    const user = userEvent.setup();
    render(<ProductionReleaseCard {...props({ payload: { ...approval.payload, openBlockingReleaseDefectIds: [], askedBecause: 'always' } })} />);
    await user.click(screen.getByRole('button', { name: /Approve and deploy/ }));
    expect(screen.getByLabelText('Reason (optional)')).not.toBeRequired();
    expect(screen.getByRole('dialog', { name: 'Deploy v0.1.0-rc.2 to production?' })).toBeInTheDocument();
  });

  it.each([
    ['approver_role', 'Only owners decide production releases in this organization. Ask an owner, or the owner can let admins decide in Settings → Release.', false, false],
    ['requested_deployment', 'You requested this deployment, so another owner or admin must approve it. You can still reject it.', false, true],
    ['accepted_risk_in_scope', 'You accepted a risk in this release, so another owner or admin must approve it. You can still reject it.', false, true],
  ] as const)('explains %s and shows only what the member may do', (reason, sentence, approve, reject) => {
    render(<ProductionReleaseCard {...props({ decisionBlockedReason: reason })} />);
    expect(screen.getByText(sentence)).toBeInTheDocument();
    expect(Boolean(screen.queryByRole('button', { name: /Approve and deploy/ }))).toBe(approve);
    expect(Boolean(screen.queryByRole('button', { name: /^Reject/ }))).toBe(reject);
  });

  it('gives a viewer no button whatever the field says', () => {
    render(<ProductionReleaseCard {...props({ role: 'VIEWER', decisionBlockedReason: null })} />);
    expect(screen.getByText('Owners and admins decide production releases.')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });

  it('says a frozen approval waits, and collapses the defect list on the release page', () => {
    render(<ProductionReleaseCard {...props({ placement: 'release', freeze: { active: true, reason: 'Launch week' } })} />);
    expect(screen.getByText(/If you approve, the deploy waits until the freeze is lifted/)).toBeInTheDocument();
    expect(screen.getByRole('heading', { level: 2, name: /Production release 0.1.0/ })).toHaveAttribute('id', 'decision-heading');
    expect(screen.getByText('Show the 102 defects in scope')).toBeInTheDocument();
  });

  it('titles a manual request by who asked', () => {
    render(<ProductionReleaseCard {...props({ payload: { ...approval.payload, trigger: 'manual', requestedBy: { id: 'u', name: 'Ada' } } })} />);
    expect(screen.getByRole('heading', { name: 'Production deploy of v0.1.0-rc.2, requested by Ada' })).toBeInTheDocument();
    expect(screen.getByText(/The deployment is queued/)).toBeInTheDocument();
  });

  it('lists a defect only a release reviewer reported fixed apart from accepted ones, and says why it is risk (S6-11, V-29)', () => {
    const payload = {
      ...approval.payload,
      verdict: 'passed' as const,
      askedBecause: 'accepted_risk' as const,
      defectsInScope: [{ defectId: '0190a000-0000-7000-8000-00000000d003', source: 'release_security_review' as const, severity: 'high' as const, title: 'Health endpoint exposes internals', status: 'fixed' as const, blocking: true, release: true }],
      defectsInScopeCount: 1,
      openBlockingReleaseDefectIds: [],
    };
    render(<ProductionReleaseCard {...props({ payload })} />);
    expect(
      screen.getByText((_, el) => el?.tagName === 'P' && el.textContent === 'Approval is needed because 1 high-severity release defect was reported fixed only by a release reviewer, not confirmed by a check.'),
    ).toBeInTheDocument();
    expect(screen.getByText('Reported fixed by a release reviewer (1)')).toBeInTheDocument();
    expect(screen.queryByText(/^Accepted earlier/)).not.toBeInTheDocument();
  });

  it('names the target branch a rejected release would be cut from again, with the fallback for older payloads (ADR 0018)', async () => {
    const user = userEvent.setup();
    const { unmount } = render(<ProductionReleaseCard {...props({ payload: { ...approval.payload, targetBranch: 'aico/beacon' } })} />);
    await user.click(screen.getByRole('button', { name: /^Reject/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('that cuts a new candidate from the latest aico/beacon.');
    unmount();
    render(<ProductionReleaseCard {...props({ payload: { ...approval.payload, targetBranch: undefined } })} />);
    await user.click(screen.getByRole('button', { name: /^Reject/ }));
    expect(screen.getByRole('dialog')).toHaveTextContent('that cuts a new candidate from the latest commit of the target branch.');
  });
});

