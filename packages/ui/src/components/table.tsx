import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

/** Wide tables should pass `containerLabel` so the scroll region is keyboard-focusable and named. */
export function Table({ className, containerLabel, ...props }: ComponentProps<'table'> & { containerLabel?: string }) {
  const region = containerLabel
    ? { role: 'region', tabIndex: 0, 'aria-label': containerLabel }
    : {};
  return (
    <div
      className="relative w-full overflow-x-auto focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
      {...region}
    >
      <table className={cn('w-full caption-bottom text-sm', className)} {...props} />
    </div>
  );
}
export function TableHeader({ className, ...props }: ComponentProps<'thead'>) {
  return <thead className={cn('[&_tr]:border-b', className)} {...props} />;
}
export function TableBody({ className, ...props }: ComponentProps<'tbody'>) {
  return <tbody className={cn('[&_tr:last-child]:border-0', className)} {...props} />;
}
export function TableRow({ className, ...props }: ComponentProps<'tr'>) {
  return <tr className={cn('border-b border-border', className)} {...props} />;
}
export function TableHead({ className, scope = 'col', ...props }: ComponentProps<'th'>) {
  return <th scope={scope} className={cn('h-10 px-3 text-left align-middle text-xs font-medium text-muted-foreground', className)} {...props} />;
}
/** A row header cell: `th scope="row"` styled like a TableCell. */
export function TableRowHeader({ className, scope = 'row', ...props }: ComponentProps<'th'>) {
  return <th scope={scope} className={cn('px-3 py-2.5 text-left align-middle font-normal', className)} {...props} />;
}
export function TableCell({ className, ...props }: ComponentProps<'td'>) {
  return <td className={cn('px-3 py-2.5 align-middle', className)} {...props} />;
}
