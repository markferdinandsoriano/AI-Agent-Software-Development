'use client';

import { useActionState } from 'react';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { toggleAgentEnabledAction } from '@/lib/actions/agents';
import { idleState } from '@/lib/actions/state';

const toggleWithToast = withSuccessToast(toggleAgentEnabledAction);

/** A suspended agent is disabled; its button reads "Re-enable", and re-enabling clears the suspension. */
export function ToggleAgentForm({ agentId, enabled, suspended }: { agentId: string; enabled: boolean; suspended: boolean }) {
  const [state, formAction, pending] = useActionState(toggleWithToast, idleState);
  const label = enabled ? 'Disable' : suspended ? 'Re-enable' : 'Enable';
  const pendingLabel = enabled ? 'Disabling…' : suspended ? 'Re-enabling…' : 'Enabling…';
  return (
    <form action={formAction}>
      <input type="hidden" name="agentId" value={agentId} />
      {/* The target state, not a toggle: re-submitting from a stale page is idempotent. */}
      <input type="hidden" name="enabled" value={enabled ? 'false' : 'true'} />
      <input type="hidden" name="suspended" value={String(suspended)} />
      <SubmitButton variant="outline" pending={pending} pendingLabel={pendingLabel}>
        {label}
      </SubmitButton>
      {/* Success is announced by the toast; only errors render inline. */}
      <FormMessage state={state.status === 'error' ? state : idleState} />
    </form>
  );
}
