'use client';

import { useActionState } from 'react';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { toggleAgentEnabledAction } from '@/lib/actions/agents';
import { idleState } from '@/lib/actions/state';

const toggleWithToast = withSuccessToast(toggleAgentEnabledAction);

export function ToggleAgentForm({ agentId, enabled }: { agentId: string; enabled: boolean }) {
  const [state, formAction, pending] = useActionState(toggleWithToast, idleState);
  return (
    <form action={formAction}>
      <input type="hidden" name="agentId" value={agentId} />
      {/* The target state, not a toggle: re-submitting from a stale page is idempotent. */}
      <input type="hidden" name="enabled" value={enabled ? 'false' : 'true'} />
      <SubmitButton variant="outline" pending={pending} pendingLabel={enabled ? 'Disabling…' : 'Enabling…'}>
        {enabled ? 'Disable' : 'Enable'}
      </SubmitButton>
      {/* Success is announced by the toast; only errors render inline. */}
      <FormMessage state={state.status === 'error' ? state : idleState} />
    </form>
  );
}
