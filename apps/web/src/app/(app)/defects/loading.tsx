import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading defects…
      </span>
      <Skeleton className="h-8 w-40 max-w-full" />
      <div className="flex flex-col gap-3 sm:flex-row sm:flex-wrap">
        {Array.from({ length: 4 }, (_, i) => (
          <Skeleton key={i} className="h-9 w-full sm:w-56" />
        ))}
      </div>
      <Skeleton className="h-4 w-96 max-w-full" />
      <Skeleton className="h-4 w-96 max-w-full" />
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} className="h-10" />
      ))}
    </div>
  );
}
