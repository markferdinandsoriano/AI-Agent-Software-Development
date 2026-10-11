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
/** The project page's Tasks heading: focus lands there after a decision on that page (Phase 4 ux §6.5). */
export const TASKS_HEADING_ID = 'tasks-heading';
const count = new Intl.NumberFormat('en-US');

export type DecisionKind = 'project_plan' | 'technical_plan';
/** Where focus goes once the card leaves: the next pending card (Approvals) or the Tasks heading (project page). */
export type FocusAfter = 'next-approval' | 'tasks';

/** Labels per approval kind (2B §5.2–5.3; Phase 4 ux §6.2, §6.4). */
function copy(kind: DecisionKind, projectName: string, tasks: number) {
  if (kind === 'technical_plan') {
    return {
      approve: 'Approve technical plan',
      approveName: `Approve technical plan for “${projectName}”`,
      rejectName: `Reject technical plan for “${projectName}”…`,
      dialogTitle: `Reject the technical plan for “${projectName}”?`,
      dialogDescription: `Its ${tasks} engineering ${tasks === 1 ? 'task is' : 'tasks are'} cancelled and won’t run. No code is written, and the project finishes with its planning documents as the record. You can’t undo this.`,
      submitReject: 'Reject technical plan',
    };
  }
  return {
    approve: 'Approve plan',
    approveName: `Approve plan for “${projectName}”`,
    rejectName: `Reject plan for “${projectName}”…`,
    dialogTitle: `Reject the plan for “${projectName}”?`,
    dialogDescription: `Its ${tasks} delegated ${tasks === 1 ? 'task is' : 'tasks are'} cancelled and won’t run. The project finishes with the CEO’s plan as its record. You can’t undo this.`,
    submitReject: 'Reject plan',
  };
}

/** After a decision the card leaves: focus the next pending card or the pending heading (§5.4), or the Tasks heading. */
function focusNext(nextApprovalId: string | null, focusAfter: FocusAfter = 'next-approval') {
  if (focusAfter === 'tasks') {
    focusWhenReady(() => document.getElementById(TASKS_HEADING_ID));
    return;
  }
  focusWhenReady(() => (nextApprovalId ? document.getElementById(`approval-${nextApprovalId}`) : null) ?? document.getElementById(PENDING_HEADING_ID));
}

interface ActionProps {
  approvalId: string;
  projectId: string;
  projectName: string;
  /** Tasks the decision moves (delegated or engineering tasks). */
  delegated: number;
  nextApprovalId: string | null;
  kind?: DecisionKind;
  focusAfter?: FocusAfter;
}

function RejectDialog({ approvalId, projectId, projectName, delegated, nextApprovalId, kind = 'project_plan', focusAfter }: ActionProps) {
  const text = copy(kind, projectName, delegated);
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
        <Button variant="outline" aria-label={text.rejectName}>
          Reject…
        </Button>
      </DialogTrigger>
      <DialogContent
        title={text.dialogTitle}
        description={text.dialogDescription}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.querySelector<HTMLTextAreaElement>(`[data-reason-field="${fieldId}"]`)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!succeeded.current) return;
          event.preventDefault();
          focusNext(nextApprovalId, focusAfter);
        }}
      >
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="approvalId" value={approvalId} />
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="kind" value={kind} />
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
              {text.submitReject}
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/** Approve (no extra confirmation: the card is the review step, U-10) and Reject… (needs a reason) for Owner and Admin. */
export function ApprovalActions(props: ActionProps) {
  const { approvalId, projectId, projectName, delegated, nextApprovalId, kind = 'project_plan', focusAfter } = props;
  const text = copy(kind, projectName, delegated);
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await approvePlanAction(previous, formData);
    if (result.status === 'success') focusNext(nextApprovalId, focusAfter);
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
          <input type="hidden" name="kind" value={kind} />
          <SubmitButton pending={pending} pendingLabel="Approving…" aria-label={pending ? undefined : text.approveName} className="w-full sm:w-auto">
            {text.approve}
          </SubmitButton>
        </form>
        <RejectDialog {...props} />
      </div>
    </div>
  );
}
