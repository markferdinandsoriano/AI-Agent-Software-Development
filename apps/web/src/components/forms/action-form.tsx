'use client';

import { Fragment, type ReactNode, useEffect, useRef, useState } from 'react';
import type { ActionState } from '@/lib/actions/state';
import { FormMessage } from './form-message';

/**
 * Shared shell for server-action forms: noValidate form, message region, and focus management. After a failed
 * submission focus moves to the first invalid field, or to the alert region when no field is flagged.
 *
 * React 19 resets uncontrolled fields after every action, and selects and switches fall back to their first-render
 * default. The fields are therefore remounted for each new action state, so `defaultValue`/`defaultChecked` are
 * re-applied from the state (entered values on error) or from fresh props (after success). Only the children are
 * remounted: the form and its message regions stay mounted so live-region updates are announced. A remounted
 * focused control leaves focus on <body>, so focus then falls back to the submit button.
 */
export function ActionForm({
  action,
  state,
  children,
  autoComplete,
}: {
  action: (formData: FormData) => void;
  state: ActionState;
  children: ReactNode;
  /** `off` on forms that take a secret (the GitHub token form, ux §7.1). */
  autoComplete?: 'off';
}) {
  const ref = useRef<HTMLFormElement>(null);
  const [generation, setGeneration] = useState({ state, count: 0 });
  if (generation.state !== state) setGeneration({ state, count: generation.count + 1 });
  useEffect(() => {
    const form = ref.current;
    if (!form || state.status === 'idle') return;
    if (state.status === 'error') {
      // `data-invalid` marks controls that can't carry aria-invalid (a radio group's first radio), in document order.
      const target = form.querySelector<HTMLElement>('[aria-invalid="true"], [data-invalid="true"]') ?? form.querySelector<HTMLElement>('[data-form-alert]');
      target?.focus();
      return;
    }
    const active = document.activeElement;
    if (!active || active === document.body) form.querySelector<HTMLElement>('button[type="submit"]')?.focus();
  }, [state]);
  return (
    <form ref={ref} action={action} noValidate autoComplete={autoComplete} className="grid gap-4">
      <FormMessage state={state} />
      <Fragment key={generation.count}>{children}</Fragment>
    </form>
  );
}
