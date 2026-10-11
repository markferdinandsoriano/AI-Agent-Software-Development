import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import type { Approval } from '@aico/shared';
import { Alert, Badge, Button, Card, CardContent } from '@aico/ui';
import { ApprovalActions, PENDING_HEADING_ID } from '@/components/approvals/approval-actions';
import { PlanDetails } from '@/components/approvals/plan-details';
import { spendLine, type Spend, TechnicalPlanCard } from '@/components/approvals/technical-plan-card';
import { TechnicalPlanDetails } from '@/components/approvals/technical-plan-details';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getUsage, loadApprovals } from '@/lib/data/live-pages';
import { formatDateTime } from '@/lib/format';
import { canManage, getActiveRole, isOwner } from '@/lib/permissions';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Approvals' };

const TITLE = 'Approvals';
const DESCRIPTION =
  'Plans wait here before agents act on them: the CEO agent’s project plans, and the Engineering Team Lead’s technical plans before any code is written. Nothing runs until an owner or admin approves.';
const LINK = 'underline underline-offset-4';

type Props = { searchParams: Promise<{ cursor?: string }> };

function When({ at }: { at: string }) {
  return <time dateTime={at}>{formatDateTime(at)}</time>;
}

function KindBadge({ kind }: { kind: Approval['kind'] }) {
  return <Badge variant="outline">{kind === 'technical_plan' ? 'Technical plan' : 'Project plan'}</Badge>;
}

function PendingCard({
  approval,
  manage,
  nextApprovalId,
  spend,
}: {
  approval: Approval;
  manage: boolean;
  nextApprovalId: string | null;
  spend: Spend | null;
}) {
  const { project } = approval;
  if (approval.kind === 'technical_plan') {
    return (
      <TechnicalPlanCard
        approvalId={approval.id}
        project={project}
        createdAt={approval.createdAt}
        payload={approval.payload}
        manage={manage}
        spend={spend}
        nextApprovalId={nextApprovalId}
        headingLevel="h3"
        focusAfter="next-approval"
      />
    );
  }
  const delegated = approval.payload.tasks.filter((task) => task.runnable).length;
  return (
    <article
      id={`approval-${approval.id}`}
      tabIndex={-1}
      aria-labelledby={`approval-${approval.id}-title`}
      className="grid scroll-mt-20 gap-4 rounded-lg border border-border bg-card p-4 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <KindBadge kind={approval.kind} />
          <h3 id={`approval-${approval.id}-title`} className="text-base font-semibold [overflow-wrap:anywhere]">
            Plan for “
            <Link href={`/projects/${project.id}`} className={LINK}>
              {project.name}
            </Link>
            ”
          </h3>
        </div>
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span>
            Proposed <When at={approval.createdAt} />
          </span>
          {project.status !== 'active' ? <ProjectStatusBadge status={project.status} /> : null}
        </p>
      </div>
      {project.status === 'paused' ? (
        <Alert variant="info" role="note">
          This project is paused. Approved tasks wait until it’s resumed.
        </Alert>
      ) : null}
      <PlanDetails plan={approval.payload} projectName={project.name} />
      <p className="text-sm text-muted-foreground">
        This plan was written by the CEO agent. Approving starts paid model runs for these tasks; each run counts toward its agent’s and the
        organization’s daily limits.
        {spendLine(spend)}
      </p>
      {manage ? (
        <ApprovalActions approvalId={approval.id} projectId={project.id} projectName={project.name} delegated={delegated} nextApprovalId={nextApprovalId} />
      ) : (
        <p className="text-sm">An owner or admin can approve or reject this plan.</p>
      )}
    </article>
  );
}

const DECISION_BADGE = {
  approved: { label: 'Approved', variant: 'success' },
  rejected: { label: 'Rejected', variant: 'destructive' },
  cancelled: { label: 'Withdrawn', variant: 'neutral' },
} as const;

function DecidedItem({ approval }: { approval: Approval }) {
  const status = approval.status === 'pending' ? null : DECISION_BADGE[approval.status];
  return (
    <li>
      <article
        id={`approval-${approval.id}`}
        tabIndex={-1}
        aria-labelledby={`approval-${approval.id}-title`}
        className="grid scroll-mt-20 gap-1.5 rounded-md border border-border p-3 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring"
      >
        <h3 id={`approval-${approval.id}-title`} className="flex flex-wrap items-center gap-2 text-sm font-medium">
          <KindBadge kind={approval.kind} />
          <Link href={`/projects/${approval.project.id}`} className={`${LINK} [overflow-wrap:anywhere]`}>
            {approval.project.name}
          </Link>
          {status ? <Badge variant={status.variant}>{status.label}</Badge> : null}
        </h3>
        <p className="text-sm text-muted-foreground">
          {approval.status === 'cancelled' ? (
            <>Withdrawn {approval.decidedAt ? <When at={approval.decidedAt} /> : null} because the project was cancelled before a decision.</>
          ) : (
            <>
              {approval.status === 'approved' ? 'Approved' : 'Rejected'} by {approval.decidedBy?.name ?? 'someone'}
              {approval.decidedAt ? (
                <>
                  {' '}
                  · <When at={approval.decidedAt} />
                </>
              ) : null}
            </>
          )}
        </p>
        {approval.status === 'rejected' && approval.reason ? (
          <p className="text-sm">
            Reason: <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{approval.reason}</span>
          </p>
        ) : null}
        <details>
          <summary className="w-fit cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            {approval.kind === 'technical_plan' ? 'View technical plan' : 'View plan'}
          </summary>
          <div className="pb-2">
            {approval.kind === 'technical_plan' ? (
              <TechnicalPlanDetails plan={approval.payload} projectName={approval.project.name} />
            ) : (
              <PlanDetails plan={approval.payload} projectName={approval.project.name} />
            )}
          </div>
        </details>
      </article>
    </li>
  );
}

export default async function ApprovalsPage({ searchParams }: Props) {
  const cursor = z.uuid().safeParse((await searchParams).cursor);
  const [me, result, usage] = await Promise.all([getMe(), loadApprovals(cursor.success ? cursor.data : undefined), getUsage('today')]);
  if (!result.ok) {
    return (
      <>
        <LiveRegion scope="approvals" snapshot={null} />
        <PageHeader title={TITLE} description={DESCRIPTION} />
        <ApiErrorState error={result.error} />
      </>
    );
  }
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const owner = role !== undefined && isOwner(role);
  const { pending, decided, nextCursor } = result.data;
  const snapshot = { items: [...pending, ...decided].map((item) => ({ id: item.id, project: item.project.name, status: item.status, kind: item.kind })) };
  const limits = usage.ok ? usage.data.limits : null;
  const spend = limits ? { spentTodayUsd: limits.organizationSpentTodayUsd, limitUsd: limits.organizationDailyLimitUsd } : null;

  return (
    <>
      <LiveRegion scope="approvals" snapshot={snapshot} resetKey={cursor.success ? cursor.data : ''} />
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-6">
        <LiveLine className="-mt-4" />
        {limits && !limits.requirePlanApproval ? (
          <p className="text-sm text-muted-foreground">
            Plan approval is turned off, so new project plans and technical plans run without waiting.
            {owner ? (
              <>
                {' '}
                <Link href="/budget#limits-heading" className={LINK}>
                  Change on Budget and Usage
                </Link>
              </>
            ) : null}
          </p>
        ) : null}
        <section aria-labelledby={PENDING_HEADING_ID} className="grid gap-3">
          <h2 id={PENDING_HEADING_ID} tabIndex={-1} className="flex items-center gap-2 text-lg font-semibold outline-none focus-visible:outline-2 focus-visible:outline-ring">
            Waiting for a decision
            <Badge variant="neutral" className="tabular-nums">
              {pending.length}
            </Badge>
          </h2>
          {pending.length === 0 ? (
            <p className="text-sm text-muted-foreground">
              No plans are waiting for a decision. A project plan appears here before any delegated task runs, and a technical plan appears before agents
              start writing code.
            </p>
          ) : (
            pending.map((approval, index) => (
              <PendingCard
                key={approval.id}
                approval={approval}
                manage={manage}
                spend={spend}
                nextApprovalId={pending[index + 1]?.id ?? pending[index - 1]?.id ?? null}
              />
            ))
          )}
        </section>
        <section aria-labelledby="decided-heading" className="grid gap-3">
          <h2 id="decided-heading" className="text-lg font-semibold">
            Decided
          </h2>
          <Card>
            <CardContent className="grid gap-4 pt-5">
              {decided.length === 0 ? (
                <p className="text-sm text-muted-foreground">{cursor.success ? 'No older decisions.' : 'No plans have been decided yet.'}</p>
              ) : (
                <ol className="grid gap-3">
                  {decided.map((approval) => (
                    <DecidedItem key={approval.id} approval={approval} />
                  ))}
                </ol>
              )}
              <nav aria-label="Decision pages" className="flex gap-2 empty:hidden">
                {cursor.success ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href="/approvals">Newest decisions</Link>
                  </Button>
                ) : null}
                {nextCursor ? (
                  <Button asChild variant="outline" size="sm">
                    <Link href={`/approvals?cursor=${encodeURIComponent(nextCursor)}`}>Older decisions</Link>
                  </Button>
                ) : null}
              </nav>
            </CardContent>
          </Card>
        </section>
      </div>
    </>
  );
}
