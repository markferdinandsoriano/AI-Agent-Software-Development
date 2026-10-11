import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading release…
      </span>
      <Skeleton className="h-8 w-48 max-w-full" />
      <Skeleton className="h-20" />
      {Array.from({ length: 7 }, (_, i) => (
        <Skeleton key={i} className="h-6" />
      ))}
      <Skeleton className="h-40" />
      <Skeleton className="h-32" />
    </div>
  );
}
