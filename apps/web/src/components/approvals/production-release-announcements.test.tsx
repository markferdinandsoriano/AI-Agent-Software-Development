import { render, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { LiveRegion } from '@/components/live/live-region';
import { PoliteAnnouncer } from '@/components/live/polite-announcer';
import { approveProductionAction, rejectProductionAction } from '@/lib/actions/approvals';
import type { ApprovalsSnapshot } from '@/lib/live/announcements';
import type { ReleaseSnapshot } from '@/lib/live/delivery-announcements';
import { productionApproval } from '../../../test/release-fixtures';
import { ProductionReleaseCard, type ProductionReleaseCardProps } from './production-release-card';

vi.mock('@/lib/actions/approvals', () => ({ approveProductionAction: vi.fn(), rejectProductionAction: vi.fn(), approvePlanAction: vi.fn(), rejectPlanAction: vi.fn() }));

const approval = productionApproval({}, { askedBecause: 'always', openBlockingReleaseDefectIds: [], defectsInScope: [], defectsInScopeCount: 0 });
const tag = approval.payload.tag;

const props = (placement: ProductionReleaseCardProps['placement']): ProductionReleaseCardProps => ({
  approvalId: approval.id,
  project: approval.project,
  createdAt: approval.createdAt,
  payload: approval.payload,
  decisionBlockedReason: null,
  role: 'OWNER',
  userId: 'me',
  nextApprovalId: null,
  placement,
  freeze: { active: false, reason: null },
  windows: [],
  nextWindowStart: '2026-10-10T09:00:00.000Z',
  currentProductionTag: null,
});

const approvals = (status: string): ApprovalsSnapshot => ({ items: [{ id: approval.id, project: approval.project.name, status, kind: 'production_release', task: tag }] });

const release = (status: string | null): ReleaseSnapshot => ({
  tag,
  finalTag: null,
  status: 'verifying',
  phase: 'awaiting_approval',
  approval: status ? { status, decidedBy: status === 'pending' ? null : 'Ada' } : null,
  reviews: { security: 'passed', qa: 'passed' },
  inProduction: false,
  rolledBackTo: null,
});

/** Everything said in any polite region on the page: the app-wide announcer, the page LiveRegion and button status spans. */
const spoken = () =>
  screen
    .getAllByRole('status')
    .map((region) => region.textContent ?? '')
    .join(' ');
const occurrences = (text: string, needle: string) => text.split(needle).length - 1;

async function decide(button: RegExp, submit: string) {
  const user = userEvent.setup();
  await user.click(screen.getByRole('button', { name: button }));
  const dialog = screen.getByRole('dialog');
  if (submit !== 'Approve and deploy') await user.type(within(dialog).getByLabelText(/^Reason/), 'Not now');
  await user.click(within(dialog).getByRole('button', { name: submit }));
}

beforeEach(() => {
  vi.mocked(approveProductionAction).mockReset().mockResolvedValue({ status: 'success', message: 'Approved.', announced: true });
  vi.mocked(rejectProductionAction).mockReset().mockResolvedValue({ status: 'success', message: 'Rejected.', announced: true });
});

describe('production decisions are announced once per page (a11y finding 2)', () => {
  it.each([
    ['approve', /Approve and deploy/, 'Approve and deploy', 'approved', approveProductionAction],
    ['reject', /^Reject/, 'Reject release', 'rejected', rejectProductionAction],
  ] as const)('on /approvals, %s is said once by the LiveRegion even though the card unmounts', async (_label, button, submit, status, action) => {
    function Page({ snap, card }: { snap: ApprovalsSnapshot; card: boolean }) {
      return (
        <>
          <PoliteAnnouncer />
          <LiveRegion scope="approvals" snapshot={snap} />
          {card ? <ProductionReleaseCard {...props('approvals')} /> : null}
        </>
      );
    }
    const { rerender } = render(<Page snap={approvals('pending')} card />);
    await decide(button, submit);
    await waitFor(() => expect(action).toHaveBeenCalled());
    // The revalidated page: the decision moved to the decided list and the card's controls are gone.
    rerender(<Page snap={approvals(status)} card={false} />);
    const sentence = `Production release ${tag} ${status}.`;
    await waitFor(() => expect(occurrences(spoken(), sentence)).toBe(1));
    expect(screen.getByTestId('polite-announcer')).toHaveTextContent('');
  });

  it('on the release page, approve is said once, as "approved by {name}"', async () => {
    function Page({ snap, card }: { snap: ReleaseSnapshot; card: boolean }) {
      return (
        <>
          <PoliteAnnouncer />
          <LiveRegion scope="release" releaseId={approval.payload.releaseId} projectId={approval.project.id} snapshot={snap} />
          {card ? <ProductionReleaseCard {...props('release')} /> : null}
        </>
      );
    }
    const { rerender } = render(<Page snap={release('pending')} card />);
    await decide(/Approve and deploy/, 'Approve and deploy');
    await waitFor(() => expect(approveProductionAction).toHaveBeenCalled());
    rerender(<Page snap={release('approved')} card={false} />);
    await waitFor(() => expect(occurrences(spoken(), 'Production release approved by Ada.')).toBe(1));
    expect(spoken()).not.toContain(`Production release ${tag} approved.`);
    expect(screen.getByTestId('polite-announcer')).toHaveTextContent('');
  });
});
