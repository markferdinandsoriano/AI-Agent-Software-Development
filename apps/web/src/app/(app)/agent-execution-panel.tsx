import Link from 'next/link';
import type { UsageSubscriptionsResponse } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { formatTokens } from '@/lib/projects/format';
import { subscriptionLine } from '@/lib/usage/format';

const UNAVAILABLE = 'Not available right now.';
const LINK = 'w-fit py-1 text-sm underline underline-offset-4';

/**
 * The overview's "Agent execution" snapshot (Phase 7 ux §6): runs started today, the AI subscriptions in one line per
 * provider (Owners and Admins only: `subscriptions` is undefined for a Viewer, null when the request failed), and the
 * decisions waiting for approval. It does not live-update (U-8).
 */
export function AgentExecutionPanel({
  runsToday,
  subscriptions,
  pendingApprovals,
}: {
  runsToday: number | null;
  subscriptions?: UsageSubscriptionsResponse | null;
  pendingApprovals: number | null;
}) {
  const now = subscriptions ? new Date(subscriptions.now) : null;
  return (
    <Card aria-labelledby="agent-execution-heading">
      <CardHeader>
        <CardTitle id="agent-execution-heading" className="text-base">
          Agent execution
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="grid gap-3 text-sm">
          <div className="grid gap-0.5">
            <dt className="text-xs text-muted-foreground">Runs today</dt>
            <dd className="tabular-nums">{runsToday === null ? UNAVAILABLE : `${formatTokens(runsToday)} started (UTC)`}</dd>
            <dd>
              <Link href="/usage" className={LINK}>
                Usage
              </Link>
            </dd>
          </div>
          {subscriptions === undefined ? null : (
            <div className="grid gap-0.5">
              <dt className="text-xs text-muted-foreground">AI subscriptions</dt>
              {subscriptions === null || now === null ? (
                <dd>{UNAVAILABLE}</dd>
              ) : subscriptions.providers.length === 0 ? (
                <dd>No agents yet</dd>
              ) : (
                subscriptions.providers.map((card) => (
                  <dd key={card.provider} className="tabular-nums [overflow-wrap:anywhere]">
                    {subscriptionLine(card, now)}
                  </dd>
                ))
              )}
            </div>
          )}
          <div className="grid gap-0.5">
            <dt className="text-xs text-muted-foreground">Decisions waiting for approval</dt>
            <dd className="tabular-nums">{pendingApprovals ?? UNAVAILABLE}</dd>
            <dd>
              <Link href="/approvals" className={LINK}>
                Approvals
              </Link>
            </dd>
          </div>
        </dl>
        <Link href="/activity" className={LINK}>
          Agent Activity
        </Link>
      </CardContent>
    </Card>
  );
}
