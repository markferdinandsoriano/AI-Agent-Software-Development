'use client';

import { useActionState } from 'react';
import { TextField } from '@/components/forms/field';
import { FormMessage } from '@/components/forms/form-message';
import { SubmitButton } from '@/components/forms/submit-button';
import { signupAction } from '@/lib/actions/auth';
import { errorsFor, idleState, valueFor } from '@/lib/actions/state';

export function SignupForm() {
  const [state, formAction, pending] = useActionState(signupAction, idleState);
  return (
    <form action={formAction} noValidate className="grid gap-4">
      <FormMessage state={state} />
      <TextField name="name" label="Your name" autoComplete="name" required defaultValue={valueFor(state, 'name')} errors={errorsFor(state, 'name')} />
      <TextField
        name="email"
        label="Email"
        type="email"
        autoComplete="email"
        required
        defaultValue={valueFor(state, 'email')}
        errors={errorsFor(state, 'email')}
      />
      <TextField
        name="password"
        label="Password"
        type="password"
        autoComplete="new-password"
        hint="At least 12 characters."
        required
        errors={errorsFor(state, 'password')}
      />
      <TextField
        name="organizationName"
        label="Company name"
        autoComplete="organization"
        required
        defaultValue={valueFor(state, 'organizationName')}
        errors={errorsFor(state, 'organizationName')}
      />
      <SubmitButton pending={pending} pendingLabel="Creating…">
        Create company
      </SubmitButton>
    </form>
  );
}
