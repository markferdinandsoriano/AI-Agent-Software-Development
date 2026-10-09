import type { Metadata } from 'next';
import Link from 'next/link';
import { overviewResponseSchema } from '@aico/shared';
import { Card, CardContent, CardHeader, CardTitle } from '@aico/ui';
import { ApiErrorState } from '@/components/states/api-error-state';
import { EmptyState } from '@/components/states/empty-state';
import { NotYetActive } from '@/components/states/not-yet-active';
import { PageHeader } from '@/components/states/page-header';
import { apiGet } from '@/lib/api/client';
import { describeAuditEntry, formatDateTime } from '@/lib/format';

export const metadata: Metadata = { title: 'Company Overview' };

function Stat({ label, value, detail, href }: { label: string; value: number; detail?: string; href: string }) {
  return (
    <Card>
      <CardContent className="grid gap-1 pt-5">
        <p className="text-sm text-muted-foreground">{label}</p>
        <p className="text-3xl font-semibold tabular-nums">{value}</p>
        <Link href={href} className="text-xs text-muted-foreground underline underline-offset-4 hover:text-foreground">
          {detail ?? 'View'}
        </Link>
      </CardContent>
    </Card>
  );
}

export default async function OverviewPage() {
  const overview = await apiGet('/api/v1/overview', overviewResponseSchema);
  if (!overview.ok) {
    return (
      <>
        <PageHeader title="Company Overview" />
        <ApiErrorState error={overview.error} />
      </>
    );
  }
  const { counts, recentActivity } = overview.data;

  return (
    <>
      <PageHeader title="Company Overview" description="Live configuration of your AI organization." />
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <Stat label="Departments" value={counts.departments} href="/organization" detail="View organization" />
        <Stat label="Agents" value={counts.agents} href="/organization" detail={`${counts.enabledAgents} enabled`} />
        <Stat label="Members" value={counts.members} href="/settings/members" detail="Manage members" />
        <Stat label="Pending invitations" value={counts.pendingInvitations} href="/settings/invitations" detail="Manage invitations" />
      </div>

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
