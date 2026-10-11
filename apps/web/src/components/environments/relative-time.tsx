import { formatDateTime } from '@/lib/format';
import { relativeAgo } from '@/lib/environments/relative';

/** "2 min ago" with the full UTC time in `title` (§1.4); re-rendered with the page, not ticking. */
export function RelativeTime({ iso }: { iso: string }) {
  return (
    <time dateTime={iso} title={formatDateTime(iso)}>
      {relativeAgo(iso)}
    </time>
  );
}
