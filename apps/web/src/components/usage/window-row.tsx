import type { UsageWindow, UsageWindowView } from '@aico/shared';
import { cn } from '@aico/ui';
import { limitTypeLine, percentOf, windowLabel, windowState, windowText } from '@/lib/usage/format';
import { LocalReset } from './local-reset';

const FILL = { normal: 'bg-primary', near: 'bg-warning', at_limit: 'bg-destructive', stopped: 'bg-destructive' } as const;

/**
 * One subscription window as a `dt`/`dd` pair (Phase 7 ux §3.3): the text carries the meaning (percentage, state,
 * reset), and the bar under it is decorative (`aria-hidden`), capped at 100% while the text shows the real value. No
 * progressbar or meter role: the value can exceed its maximum (ux §13). A stale or unreported window has no bar.
 */
export function WindowRow({ provider, window, view, now }: { provider: string; window: UsageWindow; view: UsageWindowView | null; now: Date }) {
  const state = view ? windowState(view, now) : null;
  const limit = view && (state === 'at_limit' || state === 'stopped') ? limitTypeLine(view.limitType, provider) : null;
  return (
    <div className="grid gap-1.5">
      <dt className="text-sm font-medium">{windowLabel(window)}</dt>
      <dd className="grid gap-1.5 text-sm tabular-nums [overflow-wrap:anywhere]">
        {view === null || state === null ? (
          <span>Not reported yet.</span>
        ) : (
          <>
            <span>
              {windowText(view, provider, now)}
              {state === 'stale' ? null : <LocalReset iso={view.resetsAt} />}
            </span>
            {limit ? (
              <span className="text-xs text-muted-foreground">
                {limit.text}
                {limit.code ? (
                  <>
                    {' '}
                    <code className="font-mono [overflow-wrap:anywhere]">{limit.code}</code>
                  </>
                ) : null}
              </span>
            ) : null}
            {state === 'stale' ? null : (
              <div aria-hidden="true" className="h-2 overflow-hidden rounded-full border border-border bg-muted">
                <div className={cn('h-full rounded-full forced-colors:bg-[CanvasText]', FILL[state])} style={{ width: `${Math.min(percentOf(view.utilization), 100)}%` }} />
              </div>
            )}
          </>
        )}
      </dd>
    </div>
  );
}
