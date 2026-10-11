import type { Metadata } from 'next';
import Link from 'next/link';
import { z } from 'zod';
import { type Approval, DEFAULT_RELEASE_POLICY, type MemberRole, nextWindowStart, type ReleaseWindow } from '@aico/shared';
import { Alert, Badge, Button, Card, CardContent } from '@aico/ui';
import { ApprovalActions, PENDING_HEADING_ID } from '@/components/approvals/approval-actions';
import { PlanDetails } from '@/components/approvals/plan-details';
import { ProductionReleaseCard, ProductionReleaseSummary } from '@/components/approvals/production-release-card';
import { QualityGateCard, QualityGateSummary } from '@/components/approvals/quality-gate-card';
import { type ReviewerReadiness, spendLine, type Spend, TechnicalPlanCard } from '@/components/approvals/technical-plan-card';
import { TechnicalPlanDetails } from '@/components/approvals/technical-plan-details';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { LoopbackWarning } from '@/components/releases/loopback-warning';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getUsage, loadApprovals } from '@/lib/data/live-pages';
import { getOrganizationSettings, loadAllAgents } from '@/lib/data/organization';
import { loadEnvironments } from '@/lib/data/releases';
import { servedTag } from '@/lib/environments/group';
import { formatDateTime } from '@/lib/format';
import { canManage, getActiveRole, isOwner } from '@/lib/permissions';
import { taskAnchorId } from '@/lib/projects/format';
import { missingReviewers } from '@/lib/quality/readiness';
import { getMe } from '@/lib/session';

export const metadata: Metadata = { title: 'Approvals' };

const TITLE = 'Approvals';
const DESCRIPTION =
  'Decisions wait here before agents act: the CEO agent’s project plans, the Engineering Team Lead’s technical plans, pull requests whose quality gate still has blocking defects, and releases waiting to go to production. Nothing in them runs, merges or deploys until someone with the right role decides.';
const LINK = 'underline underline-offset-4';

type Props = { searchParams: Promise<{ cursor?: string }> };

function When({ at }: { at: string }) {
  return <time dateTime={at}>{formatDateTime(at)}</time>;
}

const KIND_WORDS: Record<Approval['kind'], string> = {
  project_plan: 'Project plan',
  technical_plan: 'Technical plan',
  quality_gate: 'Quality gate',
  production_release: 'Production release',
};

/** What the production cards need from the live policy and the environments (Phase 6 ux §10.2 items 7–8). */
interface ProductionContext {
  role: MemberRole | undefined;
  userId: string | null;
  freeze: { active: boolean; reason: string | null };
  windows: readonly ReleaseWindow[];
  nextWindowStart: string;
  productionTags: ReadonlyMap<string, string | null>;
}

function KindBadge({ kind }: { kind: Approval['kind'] }) {
  return <Badge variant="outline">{KIND_WORDS[kind] ?? kind}</Badge>;
}

function PendingCard({
  approval,
  manage,
  nextApprovalId,
  spend,
  readiness,
  production,
}: {
  approval: Approval;
  manage: boolean;
  nextApprovalId: string | null;
  spend: Spend | null;
  readiness: ReviewerReadiness | null;
  production: ProductionContext;
}) {
  const { project } = approval;
  if (approval.kind === 'production_release') {
    return (
      <ProductionReleaseCard
        approvalId={approval.id}
        project={project}
        createdAt={approval.createdAt}
        payload={approval.payload}
        decisionBlockedReason={approval.decisionBlockedReason}
        role={production.role}
        userId={production.userId}
        nextApprovalId={nextApprovalId}
        placement="approvals"
        freeze={production.freeze}
        windows={production.windows}
        nextWindowStart={production.nextWindowStart}
        currentProductionTag={production.productionTags.get(project.id) ?? null}
        environmentId={approval.deployment?.environmentId ?? null}
      />
    );
  }
  if (approval.kind === 'quality_gate') {
    return (
      <QualityGateCard
        approvalId={approval.id}
        project={project}
        createdAt={approval.createdAt}
        payload={approval.payload}
        manage={manage}
        nextApprovalId={nextApprovalId}
        placement="approvals"
      />
    );
  }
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
        readiness={readiness}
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

/** "Accepted" replaces "Approved" for a quality gate: what is approved is a risk, not a plan (Phase 5 ux §1.12). */
function decisionBadge(approval: Approval) {
  if (approval.status === 'pending') return null;
  if (approval.kind === 'quality_gate' && approval.status === 'approved') return { label: 'Accepted', variant: 'success' } as const;
  return DECISION_BADGE[approval.status];
}

function DecidedQualityGate({ approval }: { approval: Extract<Approval, { kind: 'quality_gate' }> }) {
  const status = decisionBadge(approval);
  const { payload } = approval;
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
          <Link href={`/projects/${approval.project.id}#${taskAnchorId(payload.taskId)}`} className={`${LINK} [overflow-wrap:anywhere]`}>
            {payload.taskTitle}
          </Link>
          <span className="font-normal">in</span>
          <Link href={`/projects/${approval.project.id}`} className={`${LINK} [overflow-wrap:anywhere]`}>
            {approval.project.name}
          </Link>
          {status ? <Badge variant={status.variant}>{status.label}</Badge> : null}
        </h3>
        <p className="text-sm text-muted-foreground">
          {approval.status === 'cancelled' ? (
            <>
              Withdrawn {approval.decidedAt ? <When at={approval.decidedAt} /> : null} because the project was cancelled before a decision. The pull request was
              closed and its defects marked obsolete.
            </>
          ) : (
            <>
              {approval.status === 'approved' ? 'Accepted' : 'Rejected'} by {approval.decidedBy?.name ?? 'someone'}
              {approval.decidedAt ? (
                <>
                  {' '}
                  · <When at={approval.decidedAt} />
                </>
              ) : null}
            </>
          )}
        </p>
        {approval.status !== 'cancelled' && approval.reason ? (
          <p className="text-sm">
            Reason: <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{approval.reason}</span>
          </p>
        ) : null}
        <details>
          <summary className="w-fit cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            View blocking defects
          </summary>
          <div className="grid gap-3 pb-2">
            <QualityGateSummary payload={payload} currentStatuses={approval.currentDefectStatuses} headingLevel="h4" placement="approvals" />
          </div>
        </details>
      </article>
    </li>
  );
}

const WITHDRAWN_BECAUSE: Record<string, string> = {
  release_pipeline: 'the project was cancelled or the release task failed',
  manual: 'the request was cancelled',
};

/** A decided production release (Phase 6 ux §10.6). */
function DecidedProductionRelease({ approval }: { approval: Extract<Approval, { kind: 'production_release' }> }) {
  const status = decisionBadge(approval);
  const { payload } = approval;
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
          <Link href={`/releases/${payload.releaseId}`} className={`${LINK} font-mono text-xs [overflow-wrap:anywhere]`}>
            {payload.tag}
          </Link>
          <span className="font-normal">in</span>
          <Link href={`/projects/${approval.project.id}`} className={`${LINK} [overflow-wrap:anywhere]`}>
            {approval.project.name}
          </Link>
          {status ? <Badge variant={status.variant}>{status.label}</Badge> : null}
        </h3>
        <p className="text-sm text-muted-foreground">
          {approval.status === 'cancelled' ? (
            <>
              Withdrawn {approval.decidedAt ? <When at={approval.decidedAt} /> : null}: {WITHDRAWN_BECAUSE[payload.trigger] ?? 'it was withdrawn'} before a decision.
            </>
          ) : (
            <>
              {approval.status === 'approved' ? 'Approved' : 'Rejected'} by {approval.decidedBy?.name ?? 'someone'}
              {approval.decidedAt ? (
                <>
                  {' '}
                  · <When at={approval.decidedAt} />
                </>
              ) : null}
              {payload.requestedBy ? ` · requested by ${payload.requestedBy.name}` : null}
            </>
          )}
        </p>
        {approval.status !== 'cancelled' && approval.reason ? (
          <p className="text-sm">
            Reason: <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{approval.reason}</span>
          </p>
        ) : null}
        <details>
          <summary className="w-fit cursor-pointer rounded-sm py-2 text-sm font-medium focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
            View what was decided
          </summary>
          <div className="grid gap-3 pb-2">
            <ProductionReleaseSummary payload={payload} currentStatuses={approval.currentDefectStatuses} headingLevel="h4" placement="approvals" releaseId={payload.releaseId} />
          </div>
        </details>
      </article>
    </li>
  );
}

function DecidedItem({ approval }: { approval: Approval }) {
  if (approval.kind === 'quality_gate') return <DecidedQualityGate approval={approval} />;
  if (approval.kind === 'production_release') return <DecidedProductionRelease approval={approval} />;
  const status = decisionBadge(approval);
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

async function loadReadiness(): Promise<ReviewerReadiness | null> {
  const [settings, agents] = await Promise.all([getOrganizationSettings(), loadAllAgents()]);
  if (!settings.ok) return null;
  const policy = settings.data.qualityPolicy;
  return {
    policy: { maxRounds: policy.maxRemediationRounds, reviewsOn: policy.securityReview || policy.qaReview },
    missing: agents.ok ? missingReviewers(policy, agents.data.agents) : [],
  };
}

export default async function ApprovalsPage({ searchParams }: Props) {
  const cursor = z.uuid().safeParse((await searchParams).cursor);
  const [me, result, usage] = await Promise.all([getMe(), loadApprovals(cursor.success ? cursor.data : undefined), getUsage('today')]);
  // The technical-plan card names missing reviewers and the fix-round limit when the page can read them (Phase 5 ux §8).
  const readiness = result.ok && result.data.pending.some((item) => item.kind === 'technical_plan') ? await loadReadiness() : null;
  const productionPending = result.ok && result.data.pending.some((item) => item.kind === 'production_release');
  const [settings, environments] = productionPending ? await Promise.all([getOrganizationSettings(), loadEnvironments()]) : [null, null];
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
  const snapshot = {
    items: [...pending, ...decided].map((item) => ({
      id: item.id,
      project: item.project.name,
      status: item.status,
      kind: item.kind,
      task: item.kind === 'production_release' ? item.payload.tag : (item.task?.title ?? null),
    })),
  };
  const policy = settings?.ok ? settings.data.releasePolicy : DEFAULT_RELEASE_POLICY;
  const production: ProductionContext = {
    role,
    userId: me.ok ? me.data.user.id : null,
    freeze: environments?.ok ? environments.data.freeze : policy.freeze,
    windows: policy.windows,
    nextWindowStart: environments?.ok ? environments.data.nextWindowStart : nextWindowStart(policy.windows, new Date()).toISOString(),
    productionTags: new Map(
      environments?.ok ? environments.data.items.filter((env) => env.name === 'production').map((env) => [env.project.id, servedTag(env.currentRelease)] as const) : [],
    ),
  };
  const stagingLinks = pending.some((item) => item.kind === 'production_release' && item.payload.stagingUrl !== null);
  const limits = usage.ok ? usage.data.limits : null;
  const spend = limits ? { spentTodayUsd: limits.organizationSpentTodayUsd, limitUsd: limits.organizationDailyLimitUsd } : null;

  return (
    <>
      <LiveRegion scope="approvals" snapshot={snapshot} resetKey={cursor.success ? cursor.data : ''} />
      <PageHeader title={TITLE} description={DESCRIPTION} />
      <div className="grid gap-6">
        <LiveLine className="-mt-4" />
        {stagingLinks ? <LoopbackWarning /> : null}
        {limits && !limits.requirePlanApproval ? (
          <p className="text-sm text-muted-foreground">
            Plan approval is turned off, so new project plans and technical plans run without waiting. Quality gates and production releases follow their own policies.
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
              Nothing is waiting for a decision. A project plan appears before delegated tasks run, a technical plan before agents write code, a quality gate
              when a pull request still has blocking defects after its fix rounds, and a production release when the release policy asks for one.
            </p>
          ) : (
            pending.map((approval, index) => (
              <PendingCard
                key={approval.id}
                approval={approval}
                manage={manage}
                spend={spend}
                readiness={readiness}
                production={production}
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
                <p className="text-sm text-muted-foreground">{cursor.success ? 'No older decisions.' : 'Nothing has been decided yet.'}</p>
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
