import type { ReactNode } from 'react';
import { Button, type ButtonProps } from '@aico/ui';

export function SubmitButton({
  pending,
  pendingLabel,
  children,
  disabled,
  ...props
}: Omit<ButtonProps, 'type'> & { pending: boolean; pendingLabel: string; children: ReactNode }) {
  const isDisabled = pending || Boolean(disabled);
  return (
    <Button type="submit" disabled={isDisabled} aria-disabled={isDisabled} {...props}>
      {pending ? pendingLabel : children}
    </Button>
  );
}
