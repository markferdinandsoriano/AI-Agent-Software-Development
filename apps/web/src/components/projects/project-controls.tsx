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

interface CancelFacts {
  running: boolean;
  /** A plan waiting for approval: the CEO's project plan, or the Engineering Team Lead's technical plan. */
  awaiting: boolean;
  awaitingTechnicalPlan?: boolean;
  /** Pull requests still open (Phase 4 ux §7.1): they close without merging. */
  openPullRequests?: boolean;
  /** Phase 5: the task waiting behind a quality gate, if any (its decision is withdrawn). */
  qualityGateTask?: string | null;
  /** Phase 5 (A-32): the repository is on GitHub, where a closed pull request stays open. */
  github?: boolean;
  /** Phase 6 (§11.4): a release is in flight. */
  releaseInFlight?: boolean;
  /** Phase 6: the tag whose production decision is waiting, if one is. */
  productionDecisionTag?: string | null;
  /** ADR 0020: the repository's target branch ("merged into {b} stay there", GitHub ux §13 #24). */
  targetBranch?: string | null;
}

function CancelProjectDialog({
  projectId,
  projectName,
  running,
  awaiting,
  awaitingTechnicalPlan = false,
  openPullRequests = false,
  qualityGateTask = null,
  github = false,
  releaseInFlight = false,
  productionDecisionTag = null,
  targetBranch = null,
}: { projectId: string; projectName: string } & CancelFacts) {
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
          {openPullRequests ? (
            <p className="text-sm">
              Open pull requests are closed without merging. Changes already merged into{' '}
              {targetBranch ? <code className="font-mono text-xs [overflow-wrap:anywhere]">{targetBranch}</code> : 'the target branch'} stay there.
            </p>
          ) : null}
          {awaitingTechnicalPlan ? (
            <p className="text-sm">The technical plan waiting for approval is withdrawn.</p>
          ) : awaiting ? (
            <p className="text-sm">The plan waiting for approval is withdrawn.</p>
          ) : null}
          {qualityGateTask ? (
            <p className="text-sm [overflow-wrap:anywhere]">
              The quality-gate decision waiting for “{qualityGateTask}” is withdrawn, and its pull request is closed without merging.
              {github ? ' On GitHub the pull request stays open with a failed status; close it there if you like.' : null}
            </p>
          ) : null}
          {releaseInFlight ? (
            <p className="text-sm">
              The release in progress stops. Staging and production keep serving what they serve now; stop them on the Environments page if needed.
            </p>
          ) : null}
          {productionDecisionTag ? <p className="text-sm">The production decision waiting for {productionDecisionTag} is withdrawn.</p> : null}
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
  ...facts
}: {
  projectId: string;
  projectName: string;
  status: string;
} & CancelFacts) {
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
        <CancelProjectDialog projectId={projectId} projectName={projectName} {...facts} />
      </div>
      <div className="max-w-md text-left">
        <FormMessage state={message.status === 'error' ? message : idleState} />
      </div>
    </div>
  );
}
