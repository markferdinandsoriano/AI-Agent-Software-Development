'use client';

import { approveProductionAction, rejectProductionAction } from '@/lib/actions/approvals';
import { type FocusAfter, focusNext, ReasonDialog } from './approval-actions';

/**
 * Approve and deploy… / Reject… (Phase 6 ux §10.3–10.5): both outline triggers in dialogs. Approve needs a reason only
 * when open blocking defects are accepted (V-19); reject always does. After a decision focus goes to the next card or
 * the pending heading (Approvals) or the "Where it is" heading (release page).
 *
 * The result is announced once, by the page's LiveRegion (§10.7 on /approvals: "Production release {tag} approved.";
 * the release page: "Production release approved by {name}."), not here: the region is the page's first child in every
 * branch, so it survives this card unmounting after the decision, and announcing here as well said it twice.
 */
export function ProductionReleaseActions({
  approvalId,
  projectId,
  projectName,
  releaseId,
  environmentId,
  tag,
  approverRole,
  accepts,
  approveDescription,
  rejectDescription,
  manual,
  showApprove,
  nextApprovalId,
  focusAfter,
}: {
  approvalId: string;
  projectId: string;
  projectName: string;
  releaseId: string;
  environmentId: string | null;
  tag: string;
  approverRole: 'ADMIN' | 'OWNER';
  /** Open blocking defects approving accepts (0: the reason is optional). */
  accepts: number;
  approveDescription: string;
  rejectDescription: string;
  manual: boolean;
  showApprove: boolean;
  nextApprovalId: string | null;
  focusAfter: FocusAfter;
}) {
  const fields = { approvalId, projectId, releaseId, approverRole, accepts: accepts > 0 ? '1' : '0', ...(environmentId ? { environmentId } : {}) };
  const onSuccess = () => focusNext(nextApprovalId, focusAfter);
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      {showApprove ? (
        <ReasonDialog
          triggerLabel="Approve and deploy…"
          triggerName={`Approve and deploy ${tag} of “${projectName}” to production…`}
          triggerClassName="w-full sm:w-auto"
          title={accepts > 0 ? `Accept ${accepts} blocking ${accepts === 1 ? 'defect' : 'defects'} and deploy ${tag} to production?` : `Deploy ${tag} to production?`}
          description={approveDescription}
          hint={
            accepts > 0
              ? 'Saved on each accepted defect and with the approval. Owners and admins can read it; viewers can’t. Up to 1,000 characters.'
              : 'Saved with the approval. Owners and admins can read it. Up to 1,000 characters.'
          }
          optional={accepts === 0}
          submitLabel="Approve and deploy"
          submitVariant="primary"
          pendingLabel="Approving…"
          action={approveProductionAction}
          fields={fields}
          onSuccess={onSuccess}
        />
      ) : null}
      <ReasonDialog
        triggerLabel="Reject…"
        triggerName={`Reject ${tag} of “${projectName}” for production…`}
        triggerClassName="w-full sm:w-auto"
        title={`Reject ${tag} for production?`}
        description={rejectDescription}
        hint="Owners and admins can read this on the Approvals page and in the release report; viewers can’t. Up to 1,000 characters."
        submitLabel={manual ? 'Reject deployment' : 'Reject release'}
        submitVariant="destructive"
        pendingLabel="Rejecting…"
        action={rejectProductionAction}
        fields={fields}
        onSuccess={onSuccess}
      />
    </div>
  );
}
