import type { Metadata } from 'next';
import Link from 'next/link';
import { Suspense } from 'react';
import { overviewResponseSchema } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { NoticeToast } from '@/components/states/notice-toast';
import { NotYetActive } from '@/components/states/not-yet-active';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { getMe } from '@/lib/session';
import { describeAuditEntry, formatDateTime } from '@/lib/format';
import { OverviewStats } from './overview-stats';

export const metadata: Metadata = { title: 'Company Overview' };

export default async function OverviewPage() {
  const [overview, me] = await Promise.all([apiGet('/api/v1/overview', overviewResponseSchema), getMe()]);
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
      <Suspense>
        <NoticeToast />
      </Suspense>
      <PageHeader title="Company Overview" description="Live configuration of your AI organization." />
      <OverviewStats counts={counts} memberRole={role} />

      <div className="mt-6 grid gap-6 lg:grid-cols-[1fr_22rem]">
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
        <NotYetActive
          title="Agent execution"
          phase={2}
          description="Agents are registered but do not run yet. These figures appear once real work is delegated."
          items={['Running agents', 'Tasks in progress', 'Completed tasks', 'Blocked tasks', 'Pending approvals', 'AI spending']}
        />
      </div>
    </>
  );
}
