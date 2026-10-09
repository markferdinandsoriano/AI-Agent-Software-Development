import { cva, type VariantProps } from 'class-variance-authority';
import { CircleAlert, Info, TriangleAlert } from 'lucide-react';
import type { ComponentProps } from 'react';
import { cn } from '../lib/cn.ts';

const alertVariants = cva('grid gap-1 rounded-md border px-4 py-3 text-sm', {
  variants: {
    variant: {
      info: 'border-border bg-muted text-foreground',
      warning: 'border-warning/40 bg-warning/10 text-foreground',
      destructive: 'border-destructive/40 bg-destructive/10 text-foreground',
    },
  },
  defaultVariants: { variant: 'info' },
});

const variantMeta = {
  info: { Icon: Info, prefix: 'Information:', role: 'status' },
  warning: { Icon: TriangleAlert, prefix: 'Warning:', role: 'status' },
  destructive: { Icon: CircleAlert, prefix: 'Error:', role: 'alert' },
} as const;

export function Alert({
  className,
  variant,
  title,
  children,
  role,
  ...props
}: ComponentProps<'div'> & VariantProps<typeof alertVariants> & { title?: string }) {
  const meta = variantMeta[variant ?? 'info'];
  return (
    <div role={role ?? meta.role} className={cn(alertVariants({ variant }), className)} {...props}>
      <div className="flex items-start gap-2">
        <meta.Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0" />
        <div className="grid gap-1">
          <span className="sr-only">{meta.prefix}</span>
          {title ? <p className="font-medium">{title}</p> : null}
          <div>{children}</div>
        </div>
      </div>
    </div>
  );
}
