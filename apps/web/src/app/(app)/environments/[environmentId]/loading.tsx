import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading environment…
      </span>
      <Skeleton className="h-8 w-72 max-w-full" />
      <Skeleton className="h-24" />
      <Skeleton className="h-16" />
      {Array.from({ length: 5 }, (_, i) => (
        <Skeleton key={i} className="h-10" />
      ))}
    </div>
  );
}
