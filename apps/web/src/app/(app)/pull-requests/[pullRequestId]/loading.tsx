import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading pull request…
      </span>
      <Skeleton className="h-8 w-80 max-w-full" />
      <Skeleton className="h-4 w-96 max-w-full" />
      <Skeleton className="h-28" />
      <Skeleton className="h-24" />
      <Skeleton className="h-32" />
      <Skeleton className="h-40" />
    </div>
  );
}
