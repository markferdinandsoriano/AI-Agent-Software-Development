'use client';

import { useActionState } from 'react';
import { ActionForm } from '@/components/forms/action-form';
import { StateTextField } from '@/components/forms/field';
import { SubmitButton } from '@/components/forms/submit-button';
import { loginAction } from '@/lib/actions/auth';
import { idleState } from '@/lib/actions/state';

export function LoginForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(loginAction, idleState);
  return (
    <ActionForm action={formAction} state={state}>
      <input type="hidden" name="next" value={next} />
      <StateTextField state={state} name="email" label="Email" type="email" autoComplete="email" required />
      <StateTextField state={state} name="password" label="Password" type="password" autoComplete="current-password" required />
      <SubmitButton pending={pending} pendingLabel="Signing in…">
        Sign in
      </SubmitButton>
    </ActionForm>
  );
}
