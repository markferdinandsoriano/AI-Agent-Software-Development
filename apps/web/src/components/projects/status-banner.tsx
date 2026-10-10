import Link from 'next/link';
import type { ReactNode } from 'react';
import type { ProjectDetail } from '@aico/shared';
import { Alert } from '@aico/ui';
import { formatDateTime } from '@/lib/format';

export const STATUS_BANNER_ID = 'project-status-banner';

const LINK = 'underline underline-offset-4';

function When({ at }: { at: string }) {
  return <time dateTime={at}>{formatDateTime(at)}</time>;
}

/** "Paused {date} by {name}." with the documented fallbacks when the name or the date is missing. */
function byline(verb: string, at: string | null, by: { name: string } | null): ReactNode {
  if (!at) return null;
  return (
    <>
      {verb} <When at={at} />
      {by ? ` by ${by.name}` : ''}.{' '}
    </>
  );
}

function planLink(project: ProjectDetail, manage: boolean) {
  const href = project.pendingApprovalId ? `/approvals#approval-${project.pendingApprovalId}` : '/approvals';
  return (
    <Link href={href} className={LINK}>
      {manage ? 'Review the plan' : 'View the plan'}
    </Link>
  );
}

function hasPendingPlan(project: ProjectDetail): boolean {
  return project.pendingApprovalId !== null || project.tasks.some((task) => task.status === 'awaiting_approval');
}

interface Banner {
  variant: 'info' | 'warning';
  title: string;
  body: ReactNode;
}

function bannerFor(project: ProjectDetail, manage: boolean): Banner | null {
  const viewerResume = ' An owner or admin can resume it.';
  switch (project.status) {
    case 'cancelled': {
      const stopped = project.runs.some((run) => run.failureCategory === 'cancelled_by_owner' && run.costUnknown);
      return {
        variant: 'info',
        title: 'Cancelled',
        body: (
          <>
            {byline('Cancelled', project.cancelledAt, project.cancelledBy)}
            No task in this project will run again. Results and costs recorded before the cancel are kept below.
            {stopped ? ' If a model call was stopped mid-way, its cost isn’t known and isn’t included.' : null}
          </>
        ),
      };
    }
    case 'cancelling':
      return {
        variant: 'warning',
        title: 'Cancelling…',
        body: 'The run in progress is being stopped. Nothing else will start. This page updates when the cancel is finished.',
      };
    case 'paused': {
      const plan = hasPendingPlan(project) ? (
        <> A plan is also waiting for approval; approved tasks start when the project is resumed. {planLink(project, manage)}</>
      ) : null;
      if (project.pausedReason === 'org_budget_exceeded') {
        return {
          variant: 'warning',
          title: 'Paused: organization daily limit reached',
          body: (
            <>
              Paused automatically{project.pausedAt ? <> at <When at={project.pausedAt} /></> : null} because the organization reached its daily
              cost limit. Nothing restarts on its own when the limit resets at 00:00 UTC.
              {manage ? (
                <>
                  {' '}
                  Resume once there is budget left, or the owner can raise the limit on{' '}
                  <Link href="/budget" className={LINK}>
                    Budget and Usage
                  </Link>
                  .
                </>
              ) : (
                viewerResume
              )}
              {plan}
            </>
          ),
        };
      }
      return {
        variant: 'warning',
        title: 'Paused',
        body: (
          <>
            {byline('Paused', project.pausedAt, project.pausedBy)}
            No new runs start. A run that was already in progress finishes and its result is kept.
            {manage ? ' Resume to continue.' : viewerResume}
            {plan}
          </>
        ),
      };
    }
    case 'active': {
      if (!hasPendingPlan(project)) return null;
      const count = project.tasks.filter((task) => task.status === 'awaiting_approval').length;
      return {
        variant: 'info',
        title: 'Plan waiting for approval',
        body: (
          <>
            The CEO’s plan delegates {count} {count === 1 ? 'task' : 'tasks'}. {count === 1 ? 'It doesn’t' : 'They don’t'} run until an owner or admin
            approves the plan. {planLink(project, manage)}
          </>
        ),
      };
    }
    default:
      return null;
  }
}

/**
 * At most one static banner (role="note", never a live region) for paused, cancelling and cancelled projects, or a
 * plan waiting for approval. It can take focus (after a cancel, whose trigger disappears).
 */
export function StatusBanner({ project, manage }: { project: ProjectDetail; manage: boolean }) {
  const banner = bannerFor(project, manage);
  if (!banner) return null;
  return (
    <Alert
      id={STATUS_BANNER_ID}
      tabIndex={-1}
      role="note"
      variant={banner.variant}
      title={banner.title}
      className="[overflow-wrap:anywhere] outline-none focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring"
    >
      {banner.body}
    </Alert>
  );
}
