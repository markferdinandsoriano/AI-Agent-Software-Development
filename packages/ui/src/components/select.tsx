import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';
import { fieldClasses } from '../lib/field-classes.ts';


/** Native select: fully accessible and keyboard-friendly on every platform. */
export function Select({ className, ...props }: ComponentProps<'select'>) {
  return <select className={cn(fieldClasses, 'h-9', className)} {...props} />;
}
