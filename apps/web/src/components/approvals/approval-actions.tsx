'use client';

import { useActionState, useId, useRef, useState } from 'react';
import { APPROVAL_REASON_MAX_LENGTH } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { TextareaField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { approvePlanAction, rejectPlanAction } from '@/lib/actions/approvals';
import { type ActionState, errorsFor, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';

export const PENDING_HEADING_ID = 'pending-heading';
const count = new Intl.NumberFormat('en-US');

/** After a decision the card leaves the pending list: focus the next pending card, or the pending heading (§5.4). */
function focusNext(nextApprovalId: string | null) {
  focusWhenReady(() => (nextApprovalId ? document.getElementById(`approval-${nextApprovalId}`) : null) ?? document.getElementById(PENDING_HEADING_ID));
}

function RejectDialog({
  approvalId,
  projectId,
  projectName,
  delegated,
  nextApprovalId,
}: {
  approvalId: string;
  projectId: string;
  projectName: string;
  delegated: number;
  nextApprovalId: string | null;
}) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const succeeded = useRef(false);
  const fieldId = useId();
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await rejectPlanAction(previous, formData);
    if (result.status === 'success') {
      succeeded.current = true;
      setOpen(false);
      setReason('');
    }
    return result;
  }, idleState);
  const length = reason.trim().length;
  const tooLong = length > APPROVAL_REASON_MAX_LENGTH;
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        if (next) succeeded.current = false;
        setOpen(next);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" aria-label={`Reject plan for “${projectName}”…`}>
          Reject…
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Reject the plan for “${projectName}”?`}
        description={`Its ${delegated} delegated ${delegated === 1 ? 'task is' : 'tasks are'} cancelled and won’t run. The project finishes with the CEO’s plan as its record. You can’t undo this.`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.querySelector<HTMLTextAreaElement>(`[data-reason-field="${fieldId}"]`)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!succeeded.current) return;
          event.preventDefault();
          focusNext(nextApprovalId);
        }}
      >
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="approvalId" value={approvalId} />
          <input type="hidden" name="projectId" value={projectId} />
          <p className="text-sm text-muted-foreground">Fields marked * are required.</p>
          <div className="grid gap-1">
            <TextareaField
              name="reason"
              label="Reason"
              required
              rows={4}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              data-reason-field={fieldId}
              describedBy={`${fieldId}-count`}
              hint="Everyone in the organization can read this on the Approvals page. Up to 1,000 characters."
              errors={errorsFor(state, 'reason')}
            />
            <p id={`${fieldId}-count`} className={`text-xs tabular-nums ${tooLong ? 'text-destructive' : 'text-muted-foreground'}`}>
              {count.format(length)} / 1,000 characters{tooLong ? ' — too long' : ''}
            </p>
          </div>
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep reviewing</Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={pending} pendingLabel="Rejecting…">
              Reject plan
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** Approve (no extra confirmation: the card is the review step, U-10) and Reject… (needs a reason) for Owner and Admin. */
export function ApprovalActions({
  approvalId,
  projectId,
  projectName,
  delegated,
  nextApprovalId,
}: {
  approvalId: string;
  projectId: string;
  projectName: string;
  delegated: number;
  nextApprovalId: string | null;
}) {
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await approvePlanAction(previous, formData);
    if (result.status === 'success') focusNext(nextApprovalId);
    else setTimeout(() => container?.querySelector<HTMLElement>('[data-form-alert]')?.focus(), 0);
    return result;
  }, idleState);
  return (
    <div ref={setContainer} className="grid gap-2">
      <FormMessage state={state.status === 'error' ? state : idleState} />
      <div className="flex flex-col gap-2 sm:flex-row">
        <form action={formAction}>
          <input type="hidden" name="approvalId" value={approvalId} />
          <input type="hidden" name="projectId" value={projectId} />
          <SubmitButton pending={pending} pendingLabel="Approving…" aria-label={pending ? undefined : `Approve plan for “${projectName}”`} className="w-full sm:w-auto">
            Approve plan
          </SubmitButton>
        </form>
        <RejectDialog approvalId={approvalId} projectId={projectId} projectName={projectName} delegated={delegated} nextApprovalId={nextApprovalId} />
      </div>
    </div>
  );
}
