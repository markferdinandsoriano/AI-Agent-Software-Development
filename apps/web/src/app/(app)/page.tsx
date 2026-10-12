import type { Metadata } from 'next';
import Link from 'next/link';
import { overviewResponseSchema } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { getPendingApprovalCount, getUsage, getUsageSubscriptions } from '@/lib/data/live-pages';
import { getOrganizationSettings } from '@/lib/data/organization';
import { canManage, getActiveRole } from '@/lib/permissions';
import { getMe } from '@/lib/session';
import { describeAuditEntry, formatDateTime } from '@/lib/format';
import { AgentExecutionPanel } from './agent-execution-panel';
import { DeliveryPanel } from './delivery-panel';
import { OverviewStats } from './overview-stats';

export const metadata: Metadata = { title: 'Company Overview' };

export default async function OverviewPage() {
  // Phase 7 ux §6 (Q-7): one extra request, for Owners and Admins only; a Viewer never asks for the windows. It starts
  // as soon as the (request-cached) session resolves, alongside the rest, not after them.
  const [overview, me, usage, pendingApprovals, settings, subscriptions] = await Promise.all([
    apiGet('/api/v1/overview', overviewResponseSchema),
    getMe(),
    getUsage('today'),
    getPendingApprovalCount(),
    getOrganizationSettings(),
    getMe().then((session) => {
      const role = getActiveRole(session);
      return role !== undefined && canManage(role) ? getUsageSubscriptions() : null;
    }),
  ]);
  if (!overview.ok) {
    return (
      <>
        <PageHeader title="Company Overview" />
        <ApiErrorState error={overview.error} />
      </>
    );
  }
  if (!me.ok || !me.data.activeOrganization) {
    const error = me.ok ? { status: 403, code: 'NO_ORGANIZATION' as const, message: 'No active organization.' } : me.error;
    return (
      <>
        <PageHeader title="Company Overview" />
        <ApiErrorState error={error} />
      </>
    );
  }
  const { counts, recentActivity } = overview.data;
  const role = me.data.activeOrganization.role;

  return (
    <>
      <PageHeader title="Company Overview" description="Live configuration of your AI organization." />
      <OverviewStats counts={counts} memberRole={role} />

      <div className="mt-6 grid grid-cols-[minmax(0,1fr)] gap-6 lg:grid-cols-[minmax(0,1fr)_22rem]">
        <Card>
          <CardHeader>
            <CardTitle>Recent activity</CardTitle>
          </CardHeader>
          <CardContent>
            {recentActivity.length === 0 ? (
              <EmptyState title="No activity yet" description="Changes to your organization will appear here." />
            ) : (
              <ol className="grid gap-3">
                {recentActivity.map((entry) => (
                  <li key={entry.id} className="grid gap-0.5 text-sm">
                    <span>{describeAuditEntry(entry)}</span>
                    <time dateTime={entry.createdAt} className="text-xs text-muted-foreground">
                      {formatDateTime(entry.createdAt)}
                    </time>
                  </li>
                ))}
              </ol>
            )}
            <Link href="/settings/audit-log" className="mt-4 inline-block text-sm underline underline-offset-4">
              View full audit log
            </Link>
          </CardContent>
        </Card>
        <div className="grid content-start gap-6">
          <AgentExecutionPanel
            runsToday={usage.ok ? usage.data.totals.runCount : null}
            {...(subscriptions ? { subscriptions: subscriptions.ok ? subscriptions.data : null } : {})}
            pendingApprovals={pendingApprovals}
          />
          <DeliveryPanel delivery={overview.data.delivery ?? null} releasesEnabled={settings.ok ? settings.data.releasePolicy.enabled : null} />
        </div>
      </div>
    </>
  );
}
