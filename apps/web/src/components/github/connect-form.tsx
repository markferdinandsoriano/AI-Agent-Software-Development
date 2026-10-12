'use client';

import { useActionState } from 'react';
import { ActionForm } from '@/components/forms/action-form';
import { TextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { announcePolite } from '@/components/live/polite-announcer';
import { connectGitHubAction } from '@/lib/actions/github';
import { useFieldErrors } from '@/components/forms/use-field-errors';
import { type ActionState, idleState, valueFor } from '@/lib/actions/state';
import { focusWhenReady } from '@/lib/focus';
import { GITHUB_HEADING_ID } from '@/lib/github/format';

export const OWNER_HINT = 'The name in github.com/<name>, for a user or an organization.';
export const TOKEN_HINT = 'Starts with github_pat_. It’s checked with GitHub, then stored encrypted. Nobody can see it again; owners and admins see its last 4 characters.';

/**
 * The GitHub owner and token fields (ux §7.1 step 2, §8.5). The token is a password field that is never prefilled and
 * is empty after every submit: the action never echoes it (C-25) and ActionForm remounts the fields per result.
 */
export function ConnectionFields({ state, ownerDefault, ownerHint = OWNER_HINT }: { state: ActionState; ownerDefault: string; ownerHint?: string }) {
  // A field's error clears as it is edited (GitHub ux §7.1: on submit, then on change).
  const { errors, clear } = useFieldErrors(state);
  return (
    <>
      <p className="text-sm text-muted-foreground">Fields marked * are required.</p>
      <div className="grid max-w-md gap-4">
        <TextField
          name="owner"
          label="GitHub owner"
          required
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          hint={ownerHint}
          errors={errors('owner')}
          onChange={() => clear('owner')}
          defaultValue={valueFor(state, 'owner', ownerDefault)}
        />
        <TextField
          name="token"
          type="password"
          label="Token"
          required
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          hint={TOKEN_HINT}
          errors={errors('token')}
          onChange={() => clear('token')}
          data-initial-focus="token"
        />
      </div>
    </>
  );
}

/** Not connected, Owner/Admin (ux §7.1): connect, then the card re-renders connected and focus moves to "GitHub". */
export function ConnectForm({ prefillOwner }: { prefillOwner?: string | undefined }) {
  const [state, formAction, pending] = useActionState(async (previous: ActionState, formData: FormData) => {
    const result = await connectGitHubAction(previous, formData);
    if (result.status === 'success') {
      announcePolite(result.message);
      focusWhenReady(GITHUB_HEADING_ID);
    }
    return result;
  }, idleState);
  return (
    <ActionForm action={formAction} state={state} autoComplete="off">
      <input type="hidden" name="mode" value="connect" />
      <ConnectionFields state={state} ownerDefault={prefillOwner ?? ''} />
      <div>
        <SubmitButton pending={pending} pendingLabel="Checking with GitHub…" className="w-full sm:w-auto">
          Connect GitHub
        </SubmitButton>
      </div>
    </ActionForm>
  );
}
