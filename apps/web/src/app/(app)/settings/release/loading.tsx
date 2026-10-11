import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading the release policy…
      </span>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-20" />
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} className="h-8" />
      ))}
      {Array.from({ length: 3 }, (_, i) => (
        <Skeleton key={`r${i}`} className="h-12" />
      ))}
      <Skeleton className="h-16" />
    </div>
  );
}
