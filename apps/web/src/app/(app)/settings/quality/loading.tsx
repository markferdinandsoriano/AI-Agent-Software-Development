import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading the quality policy…
      </span>
      <Skeleton className="h-6 w-40" />
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={i} className="h-8" />
      ))}
      <Skeleton className="h-9 w-64 max-w-full" />
      <Skeleton className="h-9 w-64 max-w-full" />
    </div>
  );
}
