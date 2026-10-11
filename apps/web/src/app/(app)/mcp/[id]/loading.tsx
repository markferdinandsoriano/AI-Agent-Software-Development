import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading the server…
      </span>
      <Skeleton className="h-8 w-64 max-w-full" />
      <Skeleton className="h-16" />
      {Array.from({ length: 3 }, (_, i) => (
        <Skeleton key={`b${i}`} className="h-12" />
      ))}
      {Array.from({ length: 4 }, (_, i) => (
        <Skeleton key={`t${i}`} className="h-14" />
      ))}
    </div>
  );
}
