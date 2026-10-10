'use client';

import { useActionState } from 'react';
import { ActionForm } from '@/components/forms/action-form';
import { StateTextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { signupAction } from '@/lib/actions/auth';
import { idleState } from '@/lib/actions/state';

export function SignupForm() {
  const [state, formAction, pending] = useActionState(signupAction, idleState);
  return (
    <ActionForm action={formAction} state={state}>
      <StateTextField state={state} name="name" label="Your name" autoComplete="name" required />
      <StateTextField state={state} name="email" label="Email" type="email" autoComplete="email" required />
      <StateTextField
        state={state}
        name="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        hint="At least 12 characters."
        required
      />
      <StateTextField state={state} name="organizationName" label="Company name" autoComplete="organization" required />
      <SubmitButton pending={pending} pendingLabel="Creating…">
        Create company
      </SubmitButton>
    </ActionForm>
  );
}
