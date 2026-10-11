import Link from 'next/link';
import { Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { formatUsd } from '@/lib/projects/format';

const UNAVAILABLE = 'Not available right now.';
const LINK = 'w-fit py-1 text-sm underline underline-offset-4';

/**
 * The overview's "Agent execution" snapshot (ux spec §7.3): today's spend against the organization limit and the
 * plans waiting for approval, from the usage and approvals endpoints. It does not live-update (U-8).
 */
export function AgentExecutionPanel({
  spend,
  pendingApprovals,
}: {
  spend: { spentTodayUsd: string; limitUsd: string | null } | null;
  pendingApprovals: number | null;
}) {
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
            <dt className="text-xs text-muted-foreground">Spent today</dt>
            <dd className="tabular-nums">
              {spend
                ? `${formatUsd(spend.spentTodayUsd)}${spend.limitUsd ? ` of $${spend.limitUsd} organization limit` : ' · no organization limit'}`
                : UNAVAILABLE}
            </dd>
            <dd>
              <Link href="/budget" className={LINK}>
                Budget and Usage
              </Link>
            </dd>
          </div>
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
