'use client';

import { useActionState, useState } from 'react';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { cancelProjectAction, pauseProjectAction, resumeProjectAction } from '@/lib/actions/controls';
import { type ActionState, idleState } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { STATUS_BANNER_ID } from './status-banner';

export const PAUSE_BUTTON_ID = 'project-control-pause';
export const RESUME_BUTTON_ID = 'project-control-resume';

type Action = (previous: ActionState, formData: FormData) => Promise<ActionState>;

/** Runs `onSuccess` as soon as the action resolves (before the revalidated page may unmount this component). */
function afterSuccess(action: Action, onSuccess: () => void): Action {
  return async (previous, formData) => {
    const result = await action(previous, formData);
    if (result.status === 'success') onSuccess();
    return result;
  };
}

function focusAlert(container: HTMLElement | null) {
  container?.querySelector<HTMLElement>('[data-form-alert]')?.focus();
}

function CancelProjectDialog({ projectId, projectName, running, awaiting }: { projectId: string; projectName: string; running: boolean; awaiting: boolean }) {
  const [open, setOpen] = useState(false);
  const [succeeded, setSucceeded] = useState(false);
  const [state, formAction, pending] = useActionState(
    afterSuccess(cancelProjectAction, () => {
      setSucceeded(true);
      setOpen(false);
    }),
    idleState,
  );
  return (
    <Dialog
      open={open}
      onOpenChange={(next) => {
        setOpen(next);
        if (next) setSucceeded(false);
      }}
    >
      <DialogTrigger asChild>
        <Button variant="outline">Cancel project…</Button>
      </DialogTrigger>
      <DialogContent
        title={`Cancel “${projectName}”?`}
        description="The run in progress is stopped and no other task in this project runs. Results and costs recorded so far are kept. You can’t undo this."
        onCloseAutoFocus={(event) => {
          if (!succeeded) return;
          // The trigger is gone (cancelling and cancelled projects have no controls): focus the status banner.
          event.preventDefault();
          focusWhenReady(STATUS_BANNER_ID);
        }}
      >
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="projectId" value={projectId} />
          {running ? (
            <p className="text-sm">
              Completed model calls are recorded with their cost. If a call is stopped mid-way, its cost isn’t reported by the model provider, so it
              won’t appear in the totals.
            </p>
          ) : null}
          {awaiting ? <p className="text-sm">The plan waiting for approval is withdrawn.</p> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Keep project</Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={pending} pendingLabel="Cancelling…">
              Cancel project
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}

/**
 * Header actions for Owner and Admin (ux spec §2.3): Pause or Resume, and Cancel project…. Pause and Resume have no
 * confirmation; after success focus moves to the button that replaced the one pressed.
 */
export function ProjectControls({
  projectId,
  projectName,
  status,
  running,
  awaiting,
}: {
  projectId: string;
  projectName: string;
  status: string;
  running: boolean;
  awaiting: boolean;
}) {
  const [last, setLast] = useState<'pause' | 'resume'>('pause');
  const [container, setContainer] = useState<HTMLDivElement | null>(null);
  const [pauseState, pause, pausing] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const result = await pauseProjectAction(previous, formData);
      if (result.status === 'success') focusWhenReady(RESUME_BUTTON_ID);
      else setTimeout(() => focusAlert(container), 0);
      return result;
    },
    idleState,
  );
  const [resumeState, resume, resuming] = useActionState(
    async (previous: ActionState, formData: FormData) => {
      const result = await resumeProjectAction(previous, formData);
      if (result.status === 'success') focusWhenReady(PAUSE_BUTTON_ID);
      else setTimeout(() => focusAlert(container), 0);
      return result;
    },
    idleState,
  );
  if (status !== 'active' && status !== 'paused') return null;
  const message = last === 'pause' ? pauseState : resumeState;
  return (
    <div ref={setContainer} className="grid w-full justify-items-start gap-2 sm:w-auto sm:justify-items-end">
      <div className="flex flex-wrap gap-2">
        {status === 'active' ? (
          <form action={pause} onSubmit={() => setLast('pause')}>
            <input type="hidden" name="projectId" value={projectId} />
            <SubmitButton id={PAUSE_BUTTON_ID} variant="outline" pending={pausing} pendingLabel="Pausing…">
              Pause
            </SubmitButton>
          </form>
        ) : (
          <form action={resume} onSubmit={() => setLast('resume')}>
            <input type="hidden" name="projectId" value={projectId} />
            <SubmitButton id={RESUME_BUTTON_ID} pending={resuming} pendingLabel="Resuming…">
              Resume
            </SubmitButton>
          </form>
        )}
        <CancelProjectDialog projectId={projectId} projectName={projectName} running={running} awaiting={awaiting} />
      </div>
      <div className="max-w-md text-left">
        <FormMessage state={message.status === 'error' ? message : idleState} />
      </div>
    </div>
  );
}
