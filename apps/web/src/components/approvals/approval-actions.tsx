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
import { branchOr, latestOf } from '@/lib/repositories/format';

export const PENDING_HEADING_ID = 'pending-heading';
/** The project page's Tasks heading: focus lands there after a decision on that page (Phase 4 ux §6.5). */
export const TASKS_HEADING_ID = 'tasks-heading';
/** The pull request page's Merge state heading: focus lands there after a quality-gate decision (Phase 5 ux §7.4). */
export const MERGE_STATE_HEADING_ID = 'merge-state-heading';
/** The release page's "Where it is" heading: focus lands there after a production decision (Phase 6 ux §10.5). */
export const RELEASE_STATUS_HEADING_ID = 'status-heading';
const count = new Intl.NumberFormat('en-US');

export type DecisionKind = 'project_plan' | 'technical_plan';
/** Where focus goes once the card leaves: the next pending card (Approvals), the Tasks heading or the Merge state heading. */
export type FocusAfter = 'next-approval' | 'tasks' | 'merge-state' | 'release-status';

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

/** After a decision the card leaves: focus the next pending card or the pending heading (§5.4), or a page heading. */
export function focusNext(nextApprovalId: string | null, focusAfter: FocusAfter = 'next-approval') {
  if (focusAfter === 'tasks') {
    focusWhenReady(() => document.getElementById(TASKS_HEADING_ID));
    return;
  }
  if (focusAfter === 'merge-state') {
    focusWhenReady(() => document.getElementById(MERGE_STATE_HEADING_ID));
    return;
  }
  if (focusAfter === 'release-status') {
    focusWhenReady(() => document.getElementById(RELEASE_STATUS_HEADING_ID));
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

interface ReasonDialogProps {
  /** Visible trigger text ("Reject…") and its accessible name. */
  triggerLabel: string;
  triggerName: string;
  triggerClassName?: string;
  title: string;
  description: string;
  hint: string;
  submitLabel: string;
  submitVariant: 'primary' | 'destructive';
  pendingLabel: string;
  action: (previous: ActionState, formData: FormData) => Promise<ActionState>;
  /** Hidden fields sent with the reason. */
  fields: Record<string, string>;
  /** Moves focus once the dialog closed after a success (the card is gone by then). */
  onSuccess: () => void;
  /** V-19 (Phase 6): the reason is optional ("Reason (optional)", no asterisk). */
  optional?: boolean;
}

/**
 * A decision that needs a reason (2B §5.3; Phase 5 ux §7.3): the reason field takes focus, the counter is static text,
 * and the typed reason survives errors and live refreshes while the page stays mounted. Escape, Close and "Keep
 * reviewing" return focus to the trigger; after a success focus goes where `onSuccess` says.
 */
export function ReasonDialog(props: ReasonDialogProps) {
  const [open, setOpen] = useState(false);
  const [reason, setReason] = useState('');
  const succeeded = useRef(false);
  const fieldId = useId();
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await props.action(previous, formData);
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
        <Button variant="outline" aria-label={props.triggerName} className={props.triggerClassName}>
          {props.triggerLabel}
        </Button>
      </DialogTrigger>
      <DialogContent
        title={props.title}
        description={props.description}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.querySelector<HTMLTextAreaElement>(`[data-reason-field="${fieldId}"]`)?.focus();
        }}
        onCloseAutoFocus={(event) => {
          if (!succeeded.current) return;
          event.preventDefault();
          props.onSuccess();
        }}
      >
        <ActionForm action={formAction} state={state}>
          {Object.entries(props.fields).map(([name, value]) => (
            <input key={name} type="hidden" name={name} value={value} />
          ))}
          {props.optional ? null : <p className="text-sm text-muted-foreground">Fields marked * are required.</p>}
          <div className="grid gap-1">
            <TextareaField
              name="reason"
              label={props.optional ? 'Reason (optional)' : 'Reason'}
              required={!props.optional}
              rows={4}
              value={reason}
              onChange={(event) => setReason(event.target.value)}
              data-reason-field={fieldId}
              describedBy={`${fieldId}-count`}
              hint={props.hint}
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
            <SubmitButton variant={props.submitVariant} pending={pending} pendingLabel={props.pendingLabel}>
              {props.submitLabel}
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

function RejectDialog({ approvalId, projectId, projectName, delegated, nextApprovalId, kind = 'project_plan', focusAfter }: ActionProps) {
  const text = copy(kind, projectName, delegated);
  return (
    <ReasonDialog
      triggerLabel="Reject…"
      triggerName={text.rejectName}
      title={text.dialogTitle}
      description={text.dialogDescription}
      hint="Owners and admins can read this on the Approvals page. Up to 1,000 characters."
      submitLabel={text.submitReject}
      submitVariant="destructive"
      pendingLabel="Rejecting…"
      action={rejectPlanAction}
      fields={{ approvalId, projectId, kind }}
      onSuccess={() => focusNext(nextApprovalId, focusAfter)}
    />
  );
}

/** The quality gate's two decisions (Phase 5 ux §7.2 item 8, §7.3): both outline triggers, both need a reason (U-5). */
export function QualityGateActions({
  approvalId,
  projectId,
  pullRequestId,
  pullRequestNumber,
  taskTitle,
  defectCount,
  unreviewed,
  nextApprovalId,
  focusAfter,
  targetBranch = null,
}: {
  approvalId: string;
  projectId: string;
  pullRequestId: string;
  pullRequestNumber: number;
  /** ADR 0019: the branch the change merges into (GitHub ux §13 #17–18). */
  targetBranch?: string | null;
  taskTitle: string;
  defectCount: number;
  /** R3: the reviews that did not run or finish on the head (`unreviewedNotice`), said before anything else. */
  unreviewed: string | null;
  nextApprovalId: string | null;
  focusAfter: FocusAfter;
}) {
  const accepts = defectCount > 0;
  const acceptDescription = [
    unreviewed,
    accepts
      ? `Each listed defect is marked accepted with your reason, and the change merges into ${branchOr(targetBranch)} without another review.`
      : `The change merges into ${branchOr(targetBranch)} without another review.`,
    'You can’t undo a merge from here.',
  ]
    .filter(Boolean)
    .join(' ');
  const fields = { approvalId, projectId, pullRequestId, kind: 'quality_gate' };
  const onSuccess = () => focusNext(nextApprovalId, focusAfter);
  return (
    <div className="flex flex-col gap-2 sm:flex-row">
      <ReasonDialog
        triggerLabel="Accept and merge…"
        triggerName={`Accept and merge pull request #${pullRequestNumber} for “${taskTitle}”…`}
        triggerClassName="w-full sm:w-auto"
        title={
          accepts
            ? `Accept ${defectCount} blocking ${defectCount === 1 ? 'defect' : 'defects'} and merge pull request #${pullRequestNumber}?`
            : `Accept and merge pull request #${pullRequestNumber}?`
        }
        description={acceptDescription}
        hint={
          accepts
            ? 'Saved on each accepted defect. Owners and admins can read it there. Up to 1,000 characters.'
            : 'Owners and admins can read this on the Approvals page. Up to 1,000 characters.'
        }
        submitLabel="Accept and merge"
        submitVariant="primary"
        pendingLabel="Accepting…"
        action={approvePlanAction}
        fields={fields}
        onSuccess={onSuccess}
      />
      <ReasonDialog
        triggerLabel="Reject…"
        triggerName={`Reject pull request #${pullRequestNumber} for “${taskTitle}”…`}
        triggerClassName="w-full sm:w-auto"
        title={`Reject pull request #${pullRequestNumber} for “${taskTitle}”?`}
        description={`The pull request closes without merging, its open defects are marked obsolete, and the task fails. You can’t undo this, but an owner or admin can retry the task from ${latestOf(targetBranch)}.`}
        hint="Owners and admins can read this on the Approvals page. Up to 1,000 characters."
        submitLabel="Reject pull request"
        submitVariant="destructive"
        pendingLabel="Rejecting…"
        action={rejectPlanAction}
        fields={fields}
        onSuccess={onSuccess}
      />
    </div>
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
