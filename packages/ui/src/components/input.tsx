import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';
import { fieldClasses } from '../lib/field-classes.ts';

export function Input({ className, ...props }: ComponentProps<'input'>) {
  return <input className={cn(fieldClasses, 'h-9 py-1', className)} {...props} />;
}
