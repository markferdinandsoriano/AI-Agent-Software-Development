'use client';

import { useActionState } from 'react';
import { toast } from 'sonner';
import { SubmitButton } from '@/components/forms/submit-button';
import { FormMessage } from '@/components/forms/form-message';
import { toggleAgentEnabledAction } from '@/lib/actions/agents';
import { type ActionState, idleState } from '@/lib/actions/state';

async function toggleWithToast(previous: ActionState, formData: FormData): Promise<ActionState> {
  const result = await toggleAgentEnabledAction(previous, formData);
  if (result.status === 'success') toast.success(result.message);
  return result;
}

export function ToggleAgentForm({ agentId, enabled }: { agentId: string; enabled: boolean }) {
  const [state, formAction, pending] = useActionState(toggleWithToast, idleState);
  return (
    <form action={formAction}>
      <input type="hidden" name="agentId" value={agentId} />
      <input type="hidden" name="enabled" value={enabled ? 'false' : 'true'} />
      <SubmitButton variant="outline" pending={pending} pendingLabel={enabled ? 'Disabling…' : 'Enabling…'}>
        {enabled ? 'Disable' : 'Enable'}
      </SubmitButton>
      <FormMessage state={state} />
    </form>
  );
}
