import { branchOr } from '@/lib/repositories/format';
import Link from 'next/link';
import type { ReactNode } from 'react';
import type { ApprovalKind, ProjectDetail } from '@aico/shared';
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
  const technical = pendingKind(project) === 'technical_plan';
  return (
    <Link href={href} className={LINK}>
      {manage ? 'Review the' : 'View the'} {technical ? 'technical plan' : 'plan'}
    </Link>
  );
}

/**
 * A plan (not a quality gate) is waiting. Quality gates are shown on their task's status line and on the pull request
 * page, never in this banner (Phase 5 ux §7.1, U-3).
 */
function hasPendingPlan(project: ProjectDetail): boolean {
  if (pendingKind(project) === 'quality_gate') return false;
  return project.pendingApprovalId !== null || project.tasks.some((task) => task.status === 'awaiting_approval' && task.approvalKind !== 'quality_gate');
}

/** Which approval is waiting: from the embedded approval, or (fallback) the awaiting tasks' approval kind. */
export function pendingKind(project: ProjectDetail): ApprovalKind {
  const awaiting = project.tasks.filter((task) => task.status === 'awaiting_approval');
  return project.pendingApproval?.kind ?? awaiting.find((task) => task.approvalKind !== 'quality_gate')?.approvalKind ?? awaiting[0]?.approvalKind ?? 'project_plan';
}

/** The technical-plan card renders on the page itself (Phase 4 ux §6.1); the banner is only its fallback. */
export function showsTechnicalPlanCard(project: ProjectDetail): boolean {
  return project.pendingApproval?.kind === 'technical_plan';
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
            {project.tasks.some((task) => task.latestPullRequest?.status === 'merged') ? ` Changes merged into ${branchOr(project.repository?.targetBranch)} before the cancel stay there.` : null}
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
        <>
          {' '}
          A {pendingKind(project) === 'technical_plan' ? 'technical plan' : 'plan'} is also waiting for approval; approved tasks start when the project is
          resumed. {planLink(project, manage)}
        </>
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
      const count = project.tasks.filter((task) => task.status === 'awaiting_approval' && task.approvalKind !== 'quality_gate').length;
      if (pendingKind(project) === 'technical_plan') {
        if (showsTechnicalPlanCard(project)) return null;
        return {
          variant: 'info',
          title: 'Technical plan waiting for approval',
          body: (
            <>
              The Engineering Team Lead’s plan has {count} engineering {count === 1 ? 'task' : 'tasks'} ready to run. No code is written until an owner or
              admin approves it. {planLink(project, manage)}
            </>
          ),
        };
      }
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
