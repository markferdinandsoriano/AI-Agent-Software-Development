import type { MouseEvent, ReactNode } from 'react';
import { Button, cn, type ButtonProps } from '@aico/ui';

/**
 * Stays focusable while pending (aria-disabled only, never `disabled`) so keyboard focus is not dropped when
 * the form is submitted. Re-submits are blocked in onClick and announced via a polite status region.
 */
export function SubmitButton({
  pending,
  pendingLabel,
  children,
  disabled,
  onClick,
  className,
  ...props
}: Omit<ButtonProps, 'type'> & { pending: boolean; pendingLabel: string; children: ReactNode }) {
  const blocked = pending || Boolean(disabled);
  function handleClick(event: MouseEvent<HTMLButtonElement>) {
    if (blocked) {
      event.preventDefault();
      return;
    }
    onClick?.(event);
  }
  return (
    <>
      <Button
        type="submit"
        aria-disabled={blocked || undefined}
        onClick={handleClick}
        className={cn('aria-disabled:cursor-not-allowed aria-disabled:opacity-50', className)}
        {...props}
      >
        {pending ? pendingLabel : children}
      </Button>
      <span role="status" aria-live="polite" className="sr-only">
        {pending ? pendingLabel : ''}
      </span>
    </>
  );
}
