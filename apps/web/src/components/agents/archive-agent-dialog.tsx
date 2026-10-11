'use client';

import { useActionState } from 'react';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { archiveAgentAction } from '@/lib/actions/agents';
import { idleState } from '@/lib/actions/state';

/** Success redirects to /organization; on failure the dialog stays open and Radix restores focus to the trigger when it closes. */
export function ArchiveAgentDialog({ agentId, agentName, isCeo }: { agentId: string; agentName: string; isCeo: boolean }) {
  const [state, formAction, pending] = useActionState(archiveAgentAction, idleState);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">Archive</Button>
      </DialogTrigger>
      <DialogContent
        title={`Archive ${agentName}?`}
        description="It stops receiving tasks and leaves the organization chart. Its configuration history and past runs are kept. You can’t undo this in this version."
      >
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="agentId" value={agentId} />
          {isCeo ? <p className="text-sm">New projects can’t start until another CEO agent is registered.</p> : null}
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={pending} pendingLabel="Archiving…">
              Archive agent
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
