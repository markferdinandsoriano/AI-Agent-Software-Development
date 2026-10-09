'use client';

import { type ReactNode, useEffect, useRef } from 'react';
import type { ActionState } from '@/lib/actions/state';
import { FormMessage } from './form-message';

/**
 * Shared shell for server-action forms: noValidate form, message region, and focus management. After a failed
 * submission focus moves to the first invalid field, or to the alert region when no field is flagged.
 */
export function ActionForm({
  action,
  state,
  children,
}: {
  action: (formData: FormData) => void;
  state: ActionState;
  children: ReactNode;
}) {
  const ref = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.status !== 'error' || !ref.current) return;
    const target = ref.current.querySelector<HTMLElement>('[aria-invalid="true"]') ?? ref.current.querySelector<HTMLElement>('[data-form-alert]');
    target?.focus();
  }, [state]);
  return (
    <form ref={ref} action={action} noValidate className="grid gap-4">
      <FormMessage state={state} />
      {children}
    </form>
  );
}
