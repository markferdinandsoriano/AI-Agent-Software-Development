'use client';

import { useActionState, useCallback, useEffect, useState } from 'react';
import type { Department } from '@aico/shared';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { deleteDepartmentAction } from '@/lib/actions/departments';
import { idleState } from '@/lib/actions/state';
import { withSuccessToast } from './toast-action';

const deleteWithToast = withSuccessToast(deleteDepartmentAction);

function DeleteForm({ department, blockedReason, onDone }: { department: Department; blockedReason: string | null; onDone: () => void }) {
  const [state, formAction, pending] = useActionState(deleteWithToast, idleState);
  useEffect(() => {
    if (state.status === 'success') onDone();
  }, [state, onDone]);
  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="departmentId" value={department.id} />
      <DialogFooter>
        <DialogClose asChild>
          <Button variant="outline">Cancel</Button>
        </DialogClose>
        <SubmitButton variant="destructive" pending={pending} pendingLabel="Deleting…" disabled={blockedReason !== null}>
          Delete department
        </SubmitButton>
      </DialogFooter>
    </ActionForm>
  );
}

/** `blockedReason` non-null keeps the confirm button aria-disabled (SubmitButton blocks submission) and explains why. */
export function DeleteDepartmentDialog({ department, blockedReason }: { department: Department; blockedReason: string | null }) {
  const [open, setOpen] = useState(false);
  const close = useCallback(() => setOpen(false), []);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button variant="outline" size="sm">
          Delete
        </Button>
      </DialogTrigger>
      <DialogContent title={`Delete ${department.name}?`} description={blockedReason ?? 'This cannot be undone.'}>
        {open ? <DeleteForm department={department} blockedReason={blockedReason} onDone={close} /> : null}
      </DialogContent>
    </Dialog>
  );
}
