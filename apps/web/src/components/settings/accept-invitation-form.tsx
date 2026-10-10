'use client';

import { useActionState } from 'react';
import { ActionForm } from '@/components/forms/action-form';
import { TextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { acceptInvitationAction } from '@/lib/actions/invitations';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';

export function AcceptInvitationForm({ token, mode, email }: { token: string; mode: 'accept' | 'register'; email: string }) {
  const [state, formAction, pending] = useActionState(acceptInvitationAction, idleState);
  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="token" value={token} />
      {mode === 'register' ? (
        <>
          <TextField name="email-display" label="Email" value={email} readOnly />
          <TextField
            name="name"
            label="Your name"
            autoComplete="name"
            required
            maxLength={100}
            defaultValue={valueFor(state, 'name')}
            errors={errorsFor(state, 'name')}
          />
          <TextField
            name="password"
            label="Password"
            type="password"
            autoComplete="new-password"
            hint="12 to 128 characters."
            required
            errors={errorsFor(state, 'password')}
          />
        </>
      ) : null}
      <SubmitButton pending={pending} pendingLabel="Joining…">
        {mode === 'register' ? 'Create account and join' : 'Accept invitation'}
      </SubmitButton>
    </ActionForm>
  );
}
