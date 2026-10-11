import Link from 'next/link';
import type { Overview } from '@aico/shared';
import { Badge, Card, CardContent, CardHeader, CardTitle } from '@aico/ui';

const UNAVAILABLE = 'Not available right now.';
const LINK = 'w-fit py-1 text-sm underline underline-offset-4';

/**
 * The overview's "Delivery" panel (Phase 6 ux §17, V-23): a `dl` under "Agent execution", not three more stat tiles.
 * `delivery` missing reads "Not available right now." (no invented zeros); no live update (2B U-8).
 */
export function DeliveryPanel({ delivery, releasesEnabled }: { delivery: Overview['delivery'] | null; releasesEnabled: boolean | null }) {
  return (
    <Card aria-labelledby="delivery-heading">
      <CardHeader>
        <CardTitle id="delivery-heading" className="text-base">
          Delivery
        </CardTitle>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="grid gap-3 text-sm">
          <div className="grid gap-0.5">
            <dt className="text-xs text-muted-foreground">Releases in production</dt>
            <dd className="tabular-nums">{delivery ? delivery.releasesInProduction : UNAVAILABLE}</dd>
            <dd>
              <Link href="/releases" className={LINK}>
                Releases
              </Link>
            </dd>
          </div>
          <div className="grid gap-0.5">
            <dt className="text-xs text-muted-foreground">Unhealthy environments</dt>
            <dd className="flex items-center gap-2 tabular-nums">
              {delivery && delivery.environmentsUnhealthy > 0 ? <Badge variant="destructive">Unhealthy</Badge> : null}
              {delivery ? delivery.environmentsUnhealthy : UNAVAILABLE}
            </dd>
            <dd>
              <Link href="/environments" className={LINK}>
                Environments
              </Link>
            </dd>
          </div>
          <div className="grid gap-0.5">
            <dt className="text-xs text-muted-foreground">Production approvals waiting</dt>
            <dd className="tabular-nums">{delivery ? delivery.productionApprovalsWaiting : UNAVAILABLE}</dd>
            <dd>
              <Link href="/approvals" className={LINK}>
                Approvals
              </Link>
            </dd>
          </div>
        </dl>
        {releasesEnabled === false ? <p className="text-sm text-muted-foreground">Releases are turned off in the release policy.</p> : null}
      </CardContent>
    </Card>
  );
}
