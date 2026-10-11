import Link from 'next/link';
import type { ProjectStatus, TechnicalPlanPayload } from '@aico/shared';
import { Alert, Badge } from '@aico/ui';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { costNote, isTestPlanTask, missingReviewerLine, nextSteps, type PlanPolicy } from '@/lib/approvals/technical-plan';
import { formatDateTime } from '@/lib/format';
import { formatUsd } from '@/lib/projects/format';
import { ApprovalActions, type FocusAfter } from './approval-actions';
import { TechnicalPlanDetails } from './technical-plan-details';

const LINK = 'underline underline-offset-4';

/** The current quality policy and the reviewers it needs that have no enabled agent; null when unknown (fallback copy). */
export interface ReviewerReadiness {
  policy: PlanPolicy;
  missing: ('SECURITY' | 'QA')[];
}

export interface Spend {
  spentTodayUsd: string;
  limitUsd: string | null;
}

/** " Today: $x of $y organization limit." / " Today: $x spent; no organization limit." (2B), or nothing. */
export function spendLine(spend: Spend | null): string {
  if (!spend) return '';
  return spend.limitUsd ? ` Today: ${formatUsd(spend.spentTodayUsd)} of $${spend.limitUsd} organization limit.` : ` Today: ${formatUsd(spend.spentTodayUsd)} spent; no organization limit.`;
}

/**
 * The technical-plan approval card (Phase 4 ux §6.2), on Approvals (h3, project linked) and on the project page (h2,
 * plain name). The reader hears what runs, what happens next and what it costs before reaching Approve.
 */
export function TechnicalPlanCard({
  approvalId,
  project,
  createdAt,
  payload,
  manage,
  spend,
  nextApprovalId,
  headingLevel,
  focusAfter,
  readiness = null,
}: {
  approvalId: string;
  /** ADR 0020: the project page passes the repository, so the steps name its target branch and a linked check shows. */
  project: { id: string; name: string; status: ProjectStatus; repository?: { id: string; status: string; origin: string; targetBranch: string } | null };
  createdAt: string | null;
  payload: TechnicalPlanPayload;
  manage: boolean;
  spend: Spend | null;
  nextApprovalId: string | null;
  headingLevel: 'h2' | 'h3';
  focusAfter: FocusAfter;
  readiness?: ReviewerReadiness | null;
}) {
  const Heading = headingLevel;
  const Sub = headingLevel === 'h2' ? 'h3' : 'h4';
  const onApprovals = headingLevel === 'h3';
  const runnable = payload.tasks.filter((task) => task.runnable).length;
  const steps = nextSteps(payload.tasks, readiness?.policy ?? null, project.repository?.targetBranch ?? null);
  const linkedWait = project.repository?.origin === 'linked' && project.repository.status !== 'ready' ? project.repository : null;
  const noQaAgent = payload.tasks.some((task) => isTestPlanTask(task) && !task.runnable);
  const reviewerLine = readiness ? missingReviewerLine(readiness.missing) : null;
  const cost = costNote(payload.tasks, readiness?.policy ?? null);
  const titleId = `approval-${approvalId}-title`;
  return (
    <article
      id={`approval-${approvalId}`}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="grid scroll-mt-20 gap-4 rounded-lg border border-border bg-card p-4 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">Technical plan</Badge>
          <Heading id={titleId} className={`${headingLevel === 'h2' ? 'text-lg' : 'text-base'} font-semibold [overflow-wrap:anywhere]`}>
            Technical plan for “
            {onApprovals ? (
              <Link href={`/projects/${project.id}`} className={LINK}>
                {project.name}
              </Link>
            ) : (
              project.name
            )}
            ”
          </Heading>
        </div>
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          <span className="[overflow-wrap:anywhere]">
            Proposed{createdAt ? <> <time dateTime={createdAt}>{formatDateTime(createdAt)}</time></> : null} by {payload.engineeringLead.name} (Engineering
            Team Lead)
          </span>
          {project.status !== 'active' ? <ProjectStatusBadge status={project.status} /> : null}
        </p>
      </div>
      {project.status === 'paused' ? (
        <Alert variant="info" role="note">
          This project is paused. Approved tasks wait until it’s resumed.
        </Alert>
      ) : null}
      <TechnicalPlanDetails plan={payload} projectName={project.name} headingLevel={Sub} />
      {linkedWait ? (
        <p className="max-w-prose text-sm">
          Engineering tasks wait until the linked repository {linkedWait.status === 'failed' ? 'is fixed: it didn’t pass its check' : 'passes its check'}.{' '}
          <Link href={`/repositories/${linkedWait.id}`} className={LINK}>
            Open the repository
          </Link>
        </p>
      ) : null}
      {steps.length > 0 ? (
        <div className="grid gap-1">
          <Sub className="text-sm font-semibold">What happens next</Sub>
          <ol className="grid list-decimal gap-1 pl-5 text-sm">
            {steps.map((step) => (
              <li key={step} className="max-w-prose">
                {step}
              </li>
            ))}
          </ol>
        </div>
      ) : null}
      {cost ? (
        <p className="max-w-prose text-sm text-muted-foreground">
          {cost}
          {spendLine(spend)}
        </p>
      ) : null}
      {noQaAgent ? (
        <Alert variant="warning" role="note" title="No QA agent is available">
          Without one the test plan can’t be written, so no frontend, backend, security or QA task can start and the project will fail. Register a QA agent
          before approving, or retry “Plan the tests” after registering one.{reviewerLine ? ` ${reviewerLine}` : null}
          {manage ? (
            <>
              {' '}
              <Link href="/organization/agents/new" className={LINK}>
                Register a QA agent
              </Link>
            </>
          ) : null}
        </Alert>
      ) : reviewerLine ? (
        <Alert variant="warning" role="note" title="Reviewers aren’t available">
          {reviewerLine}
          {manage ? (
            <>
              {' '}
              <Link href="/organization/agents/new" className={LINK}>
                Register an agent
              </Link>
            </>
          ) : null}
        </Alert>
      ) : null}
      {manage ? (
        <ApprovalActions
          approvalId={approvalId}
          projectId={project.id}
          projectName={project.name}
          delegated={runnable}
          nextApprovalId={nextApprovalId}
          kind="technical_plan"
          focusAfter={focusAfter}
        />
      ) : (
        <p className="text-sm">An owner or admin can approve or reject this technical plan.</p>
      )}
    </article>
  );
}
