import type { ReactNode } from 'react';

/** `wrapTitle` lets long user-supplied titles (project names) wrap instead of truncating. */
export function PageHeader({
  title,
  description,
  actions,
  wrapTitle = false,
}: {
  title: string;
  description?: ReactNode;
  actions?: ReactNode;
  wrapTitle?: boolean;
}) {
  return (
    <div className="mb-6 flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        <h1 className={`${wrapTitle ? '[overflow-wrap:anywhere]' : 'truncate'} text-2xl font-semibold tracking-tight`}>{title}</h1>
        {description ? <div className="mt-1 text-sm text-muted-foreground">{description}</div> : null}
      </div>
      {actions ? <div className="flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}
