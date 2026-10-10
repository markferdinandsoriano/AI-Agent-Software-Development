'use client';

import { useActionState } from 'react';
import { Button, Dialog, DialogClose, DialogContent, DialogFooter, DialogTrigger } from '@aico/ui';
import { ActionForm } from '@/components/forms/action-form';
import { SubmitButton } from '@/components/forms/submit-button';
import { deleteAgentAction } from '@/lib/actions/agents';
import { idleState } from '@/lib/actions/state';

/** Success redirects to /organization; on failure the dialog stays open and Radix restores focus to the trigger when it closes. */
export function DeleteAgentDialog({ agentId, agentName }: { agentId: string; agentName: string }) {
  const [state, formAction, pending] = useActionState(deleteAgentAction, idleState);
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button variant="outline">Delete</Button>
      </DialogTrigger>
      <DialogContent title={`Delete ${agentName}?`} description="The agent and its configuration history will be removed. This cannot be undone.">
        <ActionForm action={formAction} state={state}>
          <input type="hidden" name="agentId" value={agentId} />
          <DialogFooter>
            <DialogClose asChild>
              <Button variant="outline">Cancel</Button>
            </DialogClose>
            <SubmitButton variant="destructive" pending={pending} pendingLabel="Deleting…">
              Delete agent
            </SubmitButton>
          </DialogFooter>
        </ActionForm>
      </DialogContent>
    </Dialog>
  );
}
