import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading scheduling…
      </span>
      <Skeleton className="h-9 w-64 max-w-full" />
      <Skeleton className="h-9 w-64 max-w-full" />
    </div>
  );
}
