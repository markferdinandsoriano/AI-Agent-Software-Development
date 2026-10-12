import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading agent activity…
      </span>
      <Skeleton className="h-8 w-48" />
      <Skeleton className="h-6 w-32" />
      {Array.from({ length: 2 }, (_, i) => (
        <Skeleton key={`now-${i}`} className="h-10" />
      ))}
      <Skeleton className="h-6 w-32" />
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-9 w-56" />
      </div>
      {Array.from({ length: 6 }, (_, i) => (
        <Skeleton key={`recent-${i}`} className="h-10" />
      ))}
    </div>
  );
}
