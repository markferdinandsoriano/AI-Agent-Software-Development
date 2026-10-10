import { Switch as SwitchPrimitive } from 'radix-ui';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

export function Switch({ className, ...props }: ComponentProps<typeof SwitchPrimitive.Root>) {
  return (
    <SwitchPrimitive.Root
      className={cn(
        'inline-flex h-6 w-11 shrink-0 items-center rounded-full border-2 border-transparent bg-input transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring hover:data-[state=checked]:bg-primary/90 disabled:cursor-not-allowed disabled:opacity-50 data-[state=checked]:bg-primary forced-colors:border-[ButtonText]',
        className,
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb className="block size-5 rounded-full bg-background shadow-sm transition-transform forced-colors:border forced-colors:border-[ButtonText] data-[state=checked]:translate-x-5" />
    </SwitchPrimitive.Root>
  );
}
