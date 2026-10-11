'use client';

import { TriangleAlert } from 'lucide-react';
import { useLiveConnection } from './live-events';

export const FALLBACK_TEXT = 'Live updates unavailable — refreshing every 10 seconds.';
export const LIVE_TEXT = 'Updates appear here as they happen.';

/** The visible connection line under each live page's header. Not a live region: the page region announces changes. */
export function LiveLine({ className = '' }: { className?: string }) {
  const { state, lastRefreshedAt } = useLiveConnection();
  if (state === 'fallback') {
    return (
      <p className={`flex min-h-4 items-start gap-1.5 text-xs text-foreground ${className}`}>
        <TriangleAlert aria-hidden="true" className="mt-px size-3.5 shrink-0" />
        <span>
          <span>{FALLBACK_TEXT}</span>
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
