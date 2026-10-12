import { Skeleton } from '@aico/ui';

export default function Loading() {
  return (
    <div className="grid gap-4" aria-busy="true">
      <span className="sr-only" role="status">
        Loading tasks…
      </span>
      <Skeleton className="h-8 w-40" />
      <div className="flex flex-wrap gap-3">
        <Skeleton className="h-9 w-56" />
        <Skeleton className="h-9 w-56" />
      </div>
      <div className="flex gap-4">
        {Array.from({ length: 3 }, (_, column) => (
          <div key={column} className={`grid w-full gap-2 md:w-72 ${column > 0 ? 'hidden md:grid' : ''}`}>
            {Array.from({ length: 3 }, (_, card) => (
              <Skeleton key={card} className="h-20" />
            ))}
          </div>
        ))}
      </div>
    </div>
  );
}
