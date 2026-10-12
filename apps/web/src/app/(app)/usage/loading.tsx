import { Skeleton } from '@aico/ui';

/** The role isn't known here, so the subscription cards' skeletons always show; a Viewer's render collapses them (ux §3.8). */
export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading usage…
      </span>
      <Skeleton className="h-8 w-32" />
      <div className="grid gap-4 lg:grid-cols-2">
        <Skeleton className="h-40" />
        <Skeleton className="h-40" />
      </div>
      <Skeleton className="h-9 w-48" />
      <Skeleton className="h-16" />
      <Skeleton className="h-40" />
      <Skeleton className="h-40" />
    </div>
  );
}
