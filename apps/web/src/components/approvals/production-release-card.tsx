import Link from 'next/link';
import type { DefectStatus, MemberRole, ProductionReleasePayload, ProjectStatus, ReleaseWindow } from '@aico/shared';
import { hasAtLeastRole, productionApprovalNeedsReason } from '@aico/shared';
import { Alert, Badge } from '@aico/ui';
import { NextWindow } from '@/components/environments/notices';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { Dot, LINK, SeverityBadge, SUMMARY_ROW } from '@/components/quality/parts';
import { latestOf } from '@/lib/repositories/format';
import { EnvironmentAddress, ImageId, Tag } from '@/components/releases/parts';
import { Sha } from '@/components/repositories/parts';
import { formatDateTime } from '@/lib/format';
import { defectSourceWord, defectStatusWord, verdictBadge } from '@/lib/quality/format';
import { releaseReportHref } from '@/lib/releases/download-proxy';
import { approverPlural, askedBecauseSentence, releaseVerdictBadge, VERDICT_DECIDED, verdictClause } from '@/lib/releases/format';
import { opensNow } from '@/lib/releases/windows';
import type { FocusAfter } from './approval-actions';
import { ProductionReleaseActions } from './production-release-actions';

export const PRODUCTION_DECISION_HEADING_ID = 'decision-heading';

type Placement = 'approvals' | 'release';
type Heading = 'h2' | 'h3' | 'h4';
const sub = (level: Heading): Heading => (level === 'h2' ? 'h3' : 'h4');

/** Card title (§1.10): the pipeline names the candidate, a manual request names who asked. */
export function productionTitle(payload: ProductionReleasePayload, projectName: string): string {
  return payload.trigger === 'manual'
    ? `Production deploy of ${payload.tag}, requested by ${payload.requestedBy?.name ?? 'a member'}`
    : `Production release ${payload.version} (candidate ${payload.candidate}) of “${projectName}”`;
}

const verificationWord = (value: string) => (value === 'not_run' ? 'not run' : value);
const reviewWord = (value: string | null) => (value === null ? 'off' : value === 'skipped' ? 'off' : verdictBadge(value).label.toLowerCase());

function DefectRow({ defect, now }: { defect: ProductionReleasePayload['defectsInScope'][number]; now: DefectStatus | undefined }) {
  return (
    <li className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
      <SeverityBadge severity={defect.severity} />
      <span className="text-muted-foreground">{defectSourceWord(defect.source)}</span>
      <Link href={`/defects/${defect.defectId}`} className={`${LINK} whitespace-pre-wrap`}>
        {defect.title}
      </Link>
      <span className="text-muted-foreground">{defect.release ? 'release defect' : defect.source === 'audit' ? 'dependency advisory' : 'accepted defect'}</span>
      {defect.status !== 'open' ? <span className="text-muted-foreground">· {defectStatusWord(defect.status)}</span> : null}
      {now && now !== defect.status ? <span className="text-muted-foreground">· now {defectStatusWord(now)}</span> : null}
    </li>
  );
}

/**
 * Items 3–6 of the card (§10.2): why it asks, the verdict, the staging verification and the defects in scope. Also the
 * decided view's "View what was decided", with each defect's current status appended (§10.6).
 */
export function ProductionReleaseSummary({
  payload,
  headingLevel,
  placement,
  currentStatuses,
  releaseId,
}: {
  payload: ProductionReleasePayload;
  headingLevel: Heading;
  placement: Placement;
  currentStatuses?: readonly { defectId: string; status: DefectStatus }[];
  releaseId: string;
}) {
  const Sub = headingLevel;
  const now = new Map((currentStatuses ?? []).map((entry) => [entry.defectId, entry.status]));
  const open = payload.defectsInScope.filter((d) => d.status === 'open' && d.blocking);
  // S6-11 (V-29): a fixed defect in scope is one only a release reviewer reported fixed; it is risk, not an acceptance.
  const reviewerFixed = payload.defectsInScope.filter((d) => d.status === 'fixed');
  const accepted = payload.defectsInScope.filter((d) => !(d.status === 'open' && d.blocking) && d.status !== 'fixed');
  const listed = payload.defectsInScope.length;
  const more = payload.defectsInScopeCount - listed;
  const verdict = releaseVerdictBadge(payload.verdict);
  const askedCount = payload.askedBecause === 'open_release_defects' ? payload.openBlockingReleaseDefectIds.length : payload.askedBecause === 'accepted_risk' ? accepted.length : 0;
  const lists = (
    <div className="grid gap-3">
      {open.length > 0 ? (
        <div className="grid gap-1">
          <p className="text-sm font-medium">Still open and blocking ({open.length})</p>
          <ol className="grid gap-1.5 text-sm">
            {open.map((defect) => (
              <DefectRow key={defect.defectId} defect={defect} now={now.get(defect.defectId)} />
            ))}
          </ol>
        </div>
      ) : null}
      {accepted.length > 0 ? (
        <div className="grid gap-1">
          <p className="text-sm font-medium">Accepted earlier ({accepted.length})</p>
          <ol className="grid gap-1.5 text-sm">
            {accepted.map((defect) => (
              <DefectRow key={defect.defectId} defect={defect} now={now.get(defect.defectId)} />
            ))}
          </ol>
        </div>
      ) : null}
      {reviewerFixed.length > 0 ? (
        <div className="grid gap-1">
          <p className="text-sm font-medium">Reported fixed by a release reviewer ({reviewerFixed.length})</p>
          <p className="text-sm text-muted-foreground">No check the platform ran confirmed these fixes, so they count as risk until someone decides.</p>
          <ol className="grid gap-1.5 text-sm">
            {reviewerFixed.map((defect) => (
              <DefectRow key={defect.defectId} defect={defect} now={now.get(defect.defectId)} />
            ))}
          </ol>
        </div>
      ) : null}
      {more > 0 ? (
        <Link href={`/defects?releaseId=${releaseId}`} className={`w-fit text-sm ${LINK}`}>
          and {more} more <span className="sr-only">defects in scope of {payload.tag}</span>
        </Link>
      ) : null}
    </div>
  );
  return (
    <>
      <p className="max-w-prose text-sm">
        <span className="font-medium">Approval is needed because</span> {askedBecauseSentence(payload.askedBecause, askedCount, payload.openBlockingReleaseDefectIds.length, payload.askedBecause === 'accepted_risk' ? reviewerFixed.length : 0)}.
      </p>
      <p className="flex max-w-prose flex-wrap items-center gap-x-2 gap-y-1 text-sm">
        <Badge variant={verdict.variant}>{verdict.label}</Badge>
        <span>{verdictClause(payload.verdict, payload.openBlockingReleaseDefectIds.length)}</span>
        <span className="text-muted-foreground">{VERDICT_DECIDED}</span>
      </p>
      <div className="grid gap-1">
        <Sub className="text-sm font-semibold">Staging verification</Sub>
        {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
        <ul role="list" className="flex flex-wrap gap-x-2 gap-y-1 text-sm">
          {[
            `Health check: ${verificationWord(payload.verification.health)}`,
            `Platform checks: ${verificationWord(payload.verification.probes)}`,
            `Smoke tests: ${verificationWord(payload.verification.smoke)}`,
            `Security release review: ${reviewWord(payload.verification.securityReview)}`,
            `QA release verification: ${reviewWord(payload.verification.qaVerification)}`,
          ].map((item, index) => (
            <li key={item} className="flex gap-x-2">
              {index > 0 ? <Dot /> : null}
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
      <div className="grid gap-1">
        <Sub className="text-sm font-semibold">Defects in scope ({payload.defectsInScopeCount})</Sub>
        {payload.defectsInScopeCount === 0 ? (
          <p className="text-sm">No defects in scope.</p>
        ) : placement === 'release' ? (
          <details className="rounded-md border border-border px-3">
            <summary className={SUMMARY_ROW}>Show the {payload.defectsInScopeCount} defects in scope</summary>
            <div className="pb-3">{lists}</div>
          </details>
        ) : (
          lists
        )}
      </div>
    </>
  );
}

export interface ProductionReleaseCardProps {
  approvalId: string;
  project: { id: string; name: string; status: ProjectStatus };
  createdAt: string;
  payload: ProductionReleasePayload;
  decisionBlockedReason: 'approver_role' | 'accepted_risk_in_scope' | 'requested_deployment' | null | undefined;
  role: MemberRole | undefined;
  userId: string | null;
  nextApprovalId: string | null;
  placement: Placement;
  freeze: { active: boolean; reason: string | null };
  windows: readonly ReleaseWindow[];
  nextWindowStart: string;
  /** The tag production serves now (the rollback target if this deploy fails), when the page knows. */
  currentProductionTag: string | null;
  environmentId?: string | null;
}

/** Who can decide (§10.3): the API's `decisionBlockedReason`, with a fallback for an older API; Viewers never decide. */
function decision(props: ProductionReleaseCardProps): { approve: boolean; reject: boolean; note: string | null } {
  const { role, payload } = props;
  const approverRole = payload.policy.approverRole;
  const deciders = approverRole === 'OWNER' ? 'Owners' : 'Owners and admins';
  if (role === undefined || role === 'VIEWER') return { approve: false, reject: false, note: `${deciders} decide production releases.` };
  let blocked = props.decisionBlockedReason;
  if (blocked === undefined) {
    blocked = !hasAtLeastRole(role, approverRole) ? 'approver_role' : payload.requestedBy && payload.requestedBy.id === props.userId ? 'requested_deployment' : null;
  }
  const another = approverPlural(approverRole);
  switch (blocked) {
    case 'approver_role':
      return {
        approve: false,
        reject: false,
        note: `Only owners decide production releases in this organization.${role === 'ADMIN' ? ' Ask an owner, or the owner can let admins decide in Settings → Release.' : ''}`,
      };
    case 'requested_deployment':
      return { approve: false, reject: true, note: `You requested this deployment, so another ${another} must approve it. You can still reject it.` };
    case 'accepted_risk_in_scope':
      return { approve: false, reject: true, note: `You accepted a risk in this release, so another ${another} must approve it. You can still reject it.` };
    default:
      return { approve: true, reject: true, note: null };
  }
}

/**
 * The production-release card (Phase 6 ux §10.2): why it asks, what passed, what is in scope and what each choice does
 * before either button. On Approvals (h3, links out) and on the release page (h2 `decision-heading`, the defect list
 * collapsed). Neither trigger is primary-coloured (5 U-5).
 */
export function ProductionReleaseCard(props: ProductionReleaseCardProps) {
  const { approvalId, project, createdAt, payload, placement } = props;
  const onApprovals = placement === 'approvals';
  const Title = onApprovals ? 'h3' : 'h2';
  const Sub = sub(Title);
  const titleId = onApprovals ? `approval-${approvalId}-title` : PRODUCTION_DECISION_HEADING_ID;
  const manual = payload.trigger === 'manual';
  const k = payload.openBlockingReleaseDefectIds.length;
  const waitsWindow = props.windows.length > 0 && !opensNow(props.nextWindowStart);
  const freezeClause = props.freeze.active ? ' Production deploys are frozen, so the deploy waits until the freeze is lifted.' : waitsWindow ? ' The deploy waits for the next deploy window.' : '';
  const fallback = props.currentProductionTag ?? 'serving nothing';
  const approveText = [
    k > 0 ? `The ${k} open blocking ${k === 1 ? 'defect is' : 'defects are'} marked accepted with your reason.` : null,
    manual ? 'The deployment is queued.' : `The release task runs again and deploys ${payload.tag} to production without new checks or model calls.`,
    freezeClause.trim() || null,
    `If production fails its check after the switch, it goes back to ${fallback} automatically.`,
    `Then the final tag v${payload.version} is recorded${payload.repositoryProvider === 'github' ? ' and a GitHub release with the changelog is created' : ''}.`,
  ]
    .filter(Boolean)
    .join(' ');
  const rejectText = manual
    ? `The deployment request is rejected. Production keeps ${fallback}.`
    : `The release is marked rejected, its open release defects become obsolete, and the release task fails. The candidate stays on staging. An owner or admin can retry the release task; that cuts a new candidate from ${latestOf(payload.targetBranch)}.`;
  const who = decision(props);
  const focusAfter: FocusAfter = onApprovals ? 'next-approval' : 'release-status';
  const releaseHref = `/releases/${payload.releaseId}`;
  return (
    <article
      id={`approval-${approvalId}`}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="grid scroll-mt-20 gap-4 rounded-lg border border-border bg-card p-4 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">Production release</Badge>
          <Title id={titleId} tabIndex={onApprovals ? undefined : -1} className={`${onApprovals ? 'text-base' : 'text-lg'} scroll-mt-20 font-semibold [overflow-wrap:anywhere] outline-none`}>
            {onApprovals ? (
              <Link href={releaseHref} className="underline underline-offset-4">
                {productionTitle(payload, project.name)}
              </Link>
            ) : (
              productionTitle(payload, project.name)
            )}
          </Title>
        </div>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-sm text-muted-foreground">
          <span className="[overflow-wrap:anywhere]">
            Project:{' '}
            <Link href={`/projects/${project.id}`} className="underline underline-offset-4">
              {project.name}
            </Link>
          </span>
          <Dot />
          <Tag>{payload.tag}</Tag>
          <Dot />
          <Sha sha={payload.commitSha} full />
          <Dot />
          <span>
            Image <ImageId imageId={payload.imageId} />
          </span>
          <Dot />
          <span>
            Requested <time dateTime={createdAt}>{formatDateTime(createdAt)}</time>
          </span>
          {manual ? (
            <>
              <Dot />
              <span>Requested by {payload.requestedBy?.name ?? 'a member'}</span>
            </>
          ) : null}
          {project.status !== 'active' ? <ProjectStatusBadge status={project.status} /> : null}
        </p>
      </div>
      <ProductionReleaseSummary payload={payload} headingLevel={Sub} placement={placement} releaseId={payload.releaseId} />
      {props.freeze.active ? (
        <Alert variant="warning" role="note">
          Production deploys are frozen: <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">“{props.freeze.reason ?? ''}”</span>. If you approve, the deploy waits until the
          freeze is lifted.
        </Alert>
      ) : waitsWindow ? (
        <p className="text-sm text-muted-foreground">
          If you approve now, the deploy waits for the next window: <NextWindow nextWindowStart={props.nextWindowStart} />.
        </p>
      ) : null}
      <div className="grid gap-1">
        <Sub className="text-sm font-semibold">What each choice does</Sub>
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="font-medium">Approve and deploy</dt>
            <dd className="max-w-prose">{approveText}</dd>
          </div>
          <div>
            <dt className="font-medium">Reject</dt>
            <dd className="max-w-prose">{rejectText}</dd>
          </div>
        </dl>
      </div>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
        {onApprovals ? (
          <Link href={`${releaseHref}#verification-heading`} className={LINK}>
            Open {payload.tag}
          </Link>
        ) : null}
        {payload.stagingUrl ? <EnvironmentAddress url={payload.stagingUrl} serving projectName={project.name} environment="staging" /> : null}
        {payload.reportVersion ? (
          <a href={releaseReportHref(payload.releaseId, 'md', payload.reportVersion)} className={LINK}>
            Report (verification stage)<span className="sr-only">: download the verification report of {payload.tag}, Markdown</span>
          </a>
        ) : null}
      </div>
      <p className="max-w-prose text-sm text-muted-foreground">
        Defect titles and review findings come from AI agents and scanners; the system decided which ones block. Read the release reviews before deciding.
        {onApprovals ? (
          <>
            {' '}
            <Link href={`${releaseHref}#verification-heading`} className={LINK}>
              Read the release reviews
            </Link>
          </>
        ) : null}
      </p>
      {who.note ? <p className="text-sm">{who.note}</p> : null}
      {who.approve || who.reject ? (
        <ProductionReleaseActions
          approvalId={approvalId}
          projectId={project.id}
          projectName={project.name}
          releaseId={payload.releaseId}
          environmentId={props.environmentId ?? null}
          tag={payload.tag}
          approverRole={payload.policy.approverRole}
          accepts={productionApprovalNeedsReason(payload) ? k : 0}
          approveDescription={`${approveText} You can roll back from the Environments page afterwards.`}
          rejectDescription={`${rejectText} You can’t undo this.`}
          manual={manual}
          showApprove={who.approve}
          nextApprovalId={props.nextApprovalId}
          focusAfter={focusAfter}
        />
      ) : null}
    </article>
  );
}
