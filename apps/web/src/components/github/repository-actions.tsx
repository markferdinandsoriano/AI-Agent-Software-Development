'use client';

import { useActionState, useId, useLayoutEffect, useRef, useState } from 'react';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { removeLinkAction, retryLinkAction } from '@/lib/actions/github';
import { type ActionState, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';

export const REPOSITORY_STATUS_ID = 'repository-status';
const ACTION = 'w-full sm:w-auto';

/** "Check again" (GitHub ux §6.2.4): no dialog; on 202 the note becomes "Checking" and focus moves to it. */
export function CheckAgainButton({ repositoryId, name }: { repositoryId: string; name: string }) {
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await retryLinkAction(previous, formData);
    if (result.status === 'success') {
      announcePolite(result.message);
      focusWhenReady(REPOSITORY_STATUS_ID);
    }
    return result;
  }, idleState);
  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="repositoryId" value={repositoryId} />
      <input type="hidden" name="name" value={name} />
      <SubmitButton variant="outline" pending={pending} pendingLabel="Requesting…" className={ACTION}>
        Check again
      </SubmitButton>
    </ActionForm>
  );
}

/**
 * "Remove link…" (GitHub ux §8.3): only while the check fails. Success navigates to the list with a notice (the
 * repository page no longer exists, G-14); refusals stay in the dialog.
 */
export function RemoveLinkDialog({
  projectId,
  projectName,
  repositoryId,
  name,
  target,
  createdTargetBranch,
}: {
  projectId: string;
  projectName: string;
  repositoryId: string;
  name: string;
  target: string;
  createdTargetBranch: boolean;
}) {
  const [open, setOpenState] = useState(false);
  const openRef = useRef(false);
  const setOpen = (next: boolean) => {
    openRef.current = next;
    setOpenState(next);
  };
  // The dialog goes away with its trigger when a live refresh ends the failure (another admin's check passed): say why
  // and move focus to the status note (§6.7). A successful removal navigates away, so it isn't "no longer available".
  const removing = useRef(false);
  useLayoutEffect(
    () => () => {
      if (!openRef.current || removing.current) return;
      announcePolite('This action is no longer available: the repository isn’t failing its check any more.');
      focusWhenReady(REPOSITORY_STATUS_ID);
    },
    [],
  );
  const dismissId = useId();
  const triggerRef = useRef<HTMLButtonElement>(null);
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    removing.current = true;
    const result = await removeLinkAction(previous, formData);
    removing.current = false;
    return result;
  }, idleState);
  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button ref={triggerRef} variant="outline" className={ACTION}>
          Remove link…
        </Button>
      </DialogTrigger>
      <DialogContent
        title={`Remove the link between ${name} and “${projectName}”?`}
        description={`“${projectName}” goes back to having no repository: you can link another one, or let AI Company create one when its first engineering task starts. Nothing changes on GitHub: ${target}${createdTargetBranch ? ', which was created when you linked,' : ''} and its protection stay. Delete them on GitHub if you don’t need them.`}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          document.getElementById(dismissId)?.focus();
        }}
      >
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="projectId" value={projectId} />
          <input type="hidden" name="repositoryId" value={repositoryId} />
          <DialogFooter>
            <DialogClose asChild>
              <Button id={dismissId} variant="outline">
                Keep the link
              </Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={pending} pendingLabel="Removing…">
              Remove link
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
