import { formatDateTime } from '@/lib/format';
import { relativeAgo } from '@/lib/environments/relative';

/**
 * "2 min ago" (§1.4); re-rendered with the page, not ticking. The full UTC time is in `dateTime`, in `title` for
 * pointer users, and in sr-only text for screen reader and keyboard users, who can't reach a `title`:
 * "2 min ago ({formatDateTime(iso)})", the full time ending in UTC. The visible text is unchanged.
 */
export function RelativeTime({ iso }: { iso: string }) {
  const absolute = formatDateTime(iso);
  return (
    <time dateTime={iso} title={absolute}>
      {relativeAgo(iso)}
      <span className="sr-only"> ({absolute})</span>
    </time>
  );
}
