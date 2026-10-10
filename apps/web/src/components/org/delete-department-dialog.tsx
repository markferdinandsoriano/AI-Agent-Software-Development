'use client';

import { useActionState, useCallback, useEffect, useId, useRef, useState } from 'react';
import type { Department } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { deleteDepartmentAction } from '@/lib/actions/departments';
import { type ActionState, idleState } from '@/lib/actions/state';
import { requestMainFocus } from './focus-after-delete';
import { withSuccessToast } from './toast-action';

const deleteWithToast = withSuccessToast(async (previous: ActionState, formData: FormData) => {
  const result = await deleteDepartmentAction(previous, formData);
  // Requested here, not in an effect: deleting the last department swaps the page to its empty state in the same
  // commit, unmounting this form before any effect runs. OrganizationView cancels it when a fallback exists.
  if (result.status === 'success') requestMainFocus();
  return result;
});

function DeleteForm({ department, blockedReason, onDone }: { department: Department; blockedReason: string | null; onDone: (department: Department) => void }) {
  const reasonId = useId();
  const [state, formAction, pending] = useActionState(deleteWithToast, idleState);
  useEffect(() => {
    if (state.status === 'success') onDone(department);
  }, [state, onDone, department]);
  return (
    <ActionForm action={formAction} state={state}>
      {blockedReason ? (
        <p id={reasonId} className="sr-only">
          {blockedReason}
        </p>
      ) : null}
      <input type="hidden" name="departmentId" value={department.id} />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <SubmitButton
          variant="destructive"
          pending={pending}
          pendingLabel="Deleting…"
          disabled={blockedReason !== null}
          aria-describedby={blockedReason ? reasonId : undefined}
        >
          Delete department
        </SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

/**
 * `blockedReason` non-null keeps the confirm button aria-disabled (SubmitButton blocks submission) and explains why.
 * The department is pinned while the dialog is open: a successful delete refreshes the page data in the same commit as
 * the success state, so the props can already describe a different department when the success handler runs.
 */
export function DeleteDepartmentDialog({
  department,
  blockedReason,
  onDeleted,
}: {
  department: Department;
  blockedReason: string | null;
  /** Called after a successful delete; the caller then owns focus (Radix's return-to-trigger is skipped). */
  onDeleted?: (department: Department) => void;
}) {
  const [pinned, setPinned] = useState<{ department: Department; blockedReason: string | null } | null>(null);
  const deleted = useRef(false);
  const current = pinned ?? { department, blockedReason };
  const close = useCallback(
    (removed: Department) => {
      deleted.current = onDeleted !== undefined;
      setPinned(null);
      onDeleted?.(removed);
    },
    [onDeleted],
  );
  return (
    <Dialog
      open={pinned !== null}
      onOpenChange={(open) => {
        setPinned(open ? { department, blockedReason } : null);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Delete
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Delete ${current.department.name}?`}
        description={current.blockedReason ?? 'This cannot be undone.'}
        onCloseAutoFocus={(event) => {
          if (deleted.current && onDeleted) {
            deleted.current = false;
            event.preventDefault();
          }
        }}
      >
        {pinned ? <DeleteForm department={pinned.department} blockedReason={pinned.blockedReason} onDone={close} /> : null}
      </DialogContent>
    </Dialog>
  );
}
