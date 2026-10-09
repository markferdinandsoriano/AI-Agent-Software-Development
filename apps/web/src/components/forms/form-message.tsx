import type { ActionState } from '@/lib/actions/state';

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
      </div>
      <div role="status" aria-live="polite" className="empty:hidden text-sm text-success">
        {state.status === 'success' && !state.announced ? state.message : null}
      </div>
    </>
  );
}
