import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading plan approval…
      </span>
      <Skeleton className="h-6 w-40" />
      <Skeleton className="h-8" />
    </div>
  );
}
