import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading environments…
      </span>
      <Skeleton className="h-8 w-48 max-w-full" />
      <Skeleton className="h-4 w-80 max-w-full" />
      {Array.from({ length: 2 }, (_, i) => (
        <div key={i} className="grid gap-3">
          <Skeleton className="h-6 w-56 max-w-full" />
          <div className="grid gap-3 sm:grid-cols-2">
            <Skeleton className="h-44" />
            <Skeleton className="h-44" />
          </div>
        </div>
      ))}
    </div>
  );
}
