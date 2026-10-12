import Link from 'next/link';
import type { ActionState } from '@/lib/actions/state';
import { ReloadButton } from './reload-button';

export function FormMessage({ state }: { state: ActionState }) {
  return (
    <>
      <div
        role="alert"
        tabIndex={-1}
        data-form-alert
        className="empty:hidden rounded-md border border-destructive/40 bg-destructive/10 px-3 py-2 text-sm outline-none"
      >
        {state.status === 'error' ? state.message : null}
        {state.status === 'error' && state.link ? (
          <>
            {' '}
            <Link href={state.link.href} className="inline-block py-0.5 font-medium underline underline-offset-4">
              {state.link.label}
            </Link>
          </>
        ) : null}
        {state.status === 'error' && state.reload ? (
          <span className="block">
            <ReloadButton />
          </span>
        ) : null}
      </div>
      <div role="status" aria-live="polite" className="empty:hidden text-sm text-success">
        {state.status === 'success' && !state.announced ? state.message : null}
      </div>
    </>
  );
}
