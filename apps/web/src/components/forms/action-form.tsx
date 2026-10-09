'use client';

import { type ReactNode, useEffect, useRef, useState } from 'react';
import type { ActionState } from '@/lib/actions/state';
import { FormMessage } from './form-message';

/**
 * Shared shell for server-action forms: noValidate form, message region, and focus management. After a failed
 * submission focus moves to the first invalid field, or to the alert region when no field is flagged.
 *
 * React 19 resets uncontrolled fields after every action, and selects and switches fall back to their first-render
 * default. The fields are therefore remounted for each new action state, so `defaultValue`/`defaultChecked` are
 * re-applied from the state (entered values on error) or from fresh props (after success).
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
  const [generation, setGeneration] = useState({ state, count: 0 });
  if (generation.state !== state) setGeneration({ state, count: generation.count + 1 });
  useEffect(() => {
    if (state.status !== 'error' || !ref.current) return;
    const target = ref.current.querySelector<HTMLElement>('[aria-invalid="true"]') ?? ref.current.querySelector<HTMLElement>('[data-form-alert]');
    target?.focus();
  }, [state]);
  return (
    <form key={generation.count} ref={ref} action={action} noValidate className="grid gap-4">
      <FormMessage state={state} />
      {children}
    </form>
  );
}
