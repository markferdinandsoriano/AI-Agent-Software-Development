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
      {/* Quality gate: eight rows (Phase 5 ux §3.7), then reviews and defects. */}
      <div className="grid h-64 content-start gap-2">
        {Array.from({ length: 8 }, (_, index) => (
          <Skeleton key={index} className="h-8" />
        ))}
      </div>
      <Skeleton className="h-40" />
      <Skeleton className="h-32" />
      <Skeleton className="h-24" />
      <Skeleton className="h-32" />
    </div>
  );
}
