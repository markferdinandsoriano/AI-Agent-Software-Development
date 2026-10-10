import Link from 'next/link';
import type { UsageResponse } from '@aico/shared';
import { Alert, Badge, cn } from '@aico/ui';
import { formatUsd, usdPercent } from '@/lib/projects/format';

const FILL = { ok: 'bg-primary', near: 'bg-warning', over: 'bg-destructive', suspended: 'bg-destructive' } as const;

/**
 * Today's organization limit (ux spec §6.2). The sentence is the text equivalent and always visible; the bar is
 * decorative. Percentages are exact and rounded down; above 100 % they are shown truthfully, the bar caps at 100 %.
 */
export function LimitMeter({ limits, owner }: { limits: UsageResponse['limits']; owner: boolean }) {
  const spent = limits.organizationSpentTodayUsd;
  const limit = limits.organizationDailyLimitUsd;
  if (limit === null) {
    return (
      <p className="text-sm">
        <span className="text-2xl font-semibold tabular-nums">{formatUsd(spent)}</span> spent today. No organization limit is set; each agent’s own
        daily limit still applies.
      </p>
    );
  }
  const percent = usdPercent(spent, limit);
  const state = limits.organizationState;
  return (
    <div className="grid gap-3">
      <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <span>
          <span className="text-2xl font-semibold tabular-nums">{formatUsd(spent)}</span> of <span className="tabular-nums">${limit}</span> spent today (
          <span className="tabular-nums">{percent}%</span>).
        </span>
        {state === 'near' ? <Badge variant="warning">Near the limit</Badge> : null}
        {state === 'over' ? <Badge variant="destructive">Limit reached</Badge> : null}
      </p>
      <div aria-hidden="true" className="h-2 overflow-hidden rounded-full border border-border bg-muted">
        <div className={cn('h-full rounded-full forced-colors:bg-[CanvasText]', FILL[state])} style={{ width: `${Math.min(percent, 100)}%` }} />
      </div>
      <p className="text-xs text-muted-foreground">Resets at 00:00 UTC. Runs stop for the whole organization when spend reaches the limit.</p>
      {state === 'over' ? (
        <Alert variant="destructive" role="note">
          No new run starts anywhere in the organization until 00:00 UTC. Projects that were in progress were paused and stay paused until someone
          resumes them.
          {owner ? (
            <>
              {' '}
              You can{' '}
              <Link href="#limits-heading" className="underline underline-offset-4">
                raise the limit below
              </Link>
              .
            </>
          ) : (
            ' The owner can raise the limit.'
          )}
        </Alert>
      ) : null}
    </div>
  );
}
