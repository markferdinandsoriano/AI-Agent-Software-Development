'use client';

import { useActionState } from 'react';
import { requestRegionFocus, useFocusRegionOnUnmount } from '@/components/org/focus-after-delete';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { withSuccessToast } from '@/components/org/toast-action';
import { revokeInvitationAction } from '@/lib/actions/invitations';
import { type ActionState, idleState } from '@/lib/actions/state';

const revokeWithToast = withSuccessToast(async (previous: ActionState, formData: FormData) => {
  const result = await revokeInvitationAction(previous, formData);
  if (result.status === 'success') requestRegionFocus('Invitations');
  return result;
});

export function RevokeInvitationButton({ invitationId, email }: { invitationId: string; email: string }) {
  const [state, formAction, pending] = useActionState(revokeWithToast, idleState);
  useFocusRegionOnUnmount();
  return (
    <form action={formAction}>
      <input type="hidden" name="invitationId" value={invitationId} />
      <SubmitButton variant="ghost" size="sm" pending={pending} pendingLabel="Revoking…" aria-label={`Revoke invitation for ${email}`}>
        Revoke
      </SubmitButton>
      {/* Success is announced by the toast; only errors render inline. */}
      <FormMessage state={state.status === 'error' ? state : idleState} />
    </form>
  );
}
