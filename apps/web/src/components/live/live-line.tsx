'use client';

import { TriangleAlert } from 'lucide-react';
import { useLiveConnection } from './live-events';

export const FALLBACK_TEXT = 'Live updates unavailable — refreshing every 10 seconds.';
export const FALLBACK_NO_POLL_TEXT = 'Live updates unavailable — reload the page to see the latest figures.';
export const LIVE_TEXT = 'Updates appear here as they happen.';

/**
 * The visible connection line under each live page's header. Not a live region: the page region announces changes.
 * `polling` false (a page subscribed without polling) never promises the 10-second refresh.
 */
export function LiveLine({ className = '', polling = true }: { className?: string; polling?: boolean }) {
  const { state, lastRefreshedAt } = useLiveConnection();
  if (state === 'fallback') {
    return (
      <p className={`flex min-h-4 items-start gap-1.5 text-xs text-foreground ${className}`}>
        <TriangleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
        <span>
          <span>{polling ? FALLBACK_TEXT : FALLBACK_NO_POLL_TEXT}</span>
          {lastRefreshedAt ? (
            <span>
              {' '}
              Last refreshed <time dateTime={lastRefreshedAt}>{lastRefreshedAt.slice(11, 19)}</time> UTC.
            </span>
          ) : null}
        </span>
      </p>
    );
  }
  return <p className={`min-h-4 text-xs text-muted-foreground ${className}`}>{state === 'live' ? LIVE_TEXT : null}</p>;
}
