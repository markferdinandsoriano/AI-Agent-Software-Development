import Link from 'next/link';
import type { DefectStatus, ProjectStatus, QualityGatePayload } from '@aico/shared';
import { AGENT_ROLE_LABELS } from '@aico/shared';
import { Alert, Badge } from '@aico/ui';
import { ProjectStatusBadge } from '@/components/projects/status-badges';
import { Sha } from '@/components/repositories/parts';
import { Dot, LINK, Location, MONO, PROSE, SeverityBadge, SUMMARY_ROW } from '@/components/quality/parts';
import { formatDateTime } from '@/lib/format';
import { taskAnchorId } from '@/lib/projects/format';
import { defectSourceWord, defectStatusWord, gateLabel, gateResult, orderGates, stopReasonSentence, unreviewedNotice } from '@/lib/quality/format';
import { shortSha } from '@/lib/repositories/format';

/** The branch name in MONO, or "the target branch" when the approval predates ADR 0020 (GitHub ux §13 #15–16). */
function Target({ name }: { name: string | undefined }) {
  return name ? <code className={MONO}>{name}</code> : <>the target branch</>;
}
import { type FocusAfter, QualityGateActions } from './approval-actions';

export const DECISION_HEADING_ID = 'decision-heading';

type Placement = 'approvals' | 'pull-request';
type Heading = 'h2' | 'h3' | 'h4';

const sub = (level: Heading): Heading => (level === 'h2' ? 'h3' : 'h4');

function BlockingDefectList({
  payload,
  currentStatuses,
}: {
  payload: QualityGatePayload;
  currentStatuses?: readonly { defectId: string; status: DefectStatus }[] | undefined;
}) {
  const now = new Map((currentStatuses ?? []).map((entry) => [entry.defectId, entry.status]));
  const more = payload.blockingDefectCount - payload.blockingDefects.length;
  return (
    <ol aria-label="Blocking defects" className="grid gap-1.5 text-sm">
      {payload.blockingDefects.map((defect) => {
        const status = now.get(defect.defectId);
        return (
          <li key={defect.defectId} className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <SeverityBadge severity={defect.severity} />
            <span className="text-muted-foreground">{defectSourceWord(defect.source)}</span>
            <Link href={`/defects/${defect.defectId}`} className={`${LINK} whitespace-pre-wrap`}>
              {defect.title}
            </Link>
            {defect.path ? <Location path={defect.path} line={defect.line} /> : null}
            {status ? <span className="text-muted-foreground">· now {defectStatusWord(status)}</span> : null}
          </li>
        );
      })}
      {more > 0 ? (
        <li>
          <Link
            href={`/defects?pullRequestId=${payload.pullRequest.id}&status=open`}
            aria-label={`and ${more} more blocking defects of pull request #${payload.pullRequest.number}`}
            className={LINK}
          >
            and {more} more
          </Link>
        </li>
      ) : null}
    </ol>
  );
}

/**
 * Items 3–5 of the card (§7.2): why it stopped, the gate results and the blocking defects. Read-only, also used in the
 * decided list (§7.5) with each defect's current status appended.
 */
export function QualityGateSummary({
  payload,
  currentStatuses,
  headingLevel,
  placement,
}: {
  payload: QualityGatePayload;
  currentStatuses?: readonly { defectId: string; status: DefectStatus }[];
  headingLevel: Heading;
  placement: Placement;
}) {
  const Sub = headingLevel;
  const why = stopReasonSentence({ stoppedBecause: payload.stoppedBecause, rounds: payload.rounds, maxRounds: payload.maxRounds, count: payload.blockingDefectCount, role: payload.role });
  const gatesId = `gates-${payload.pullRequest.id}-${placement}`;
  const defects = <BlockingDefectList payload={payload} currentStatuses={currentStatuses} />;
  return (
    <>
      <p className="max-w-prose text-sm">
        {why.lead ? <span className="font-medium">{why.lead}</span> : null} {why.rest}
      </p>
      <div className="grid gap-1">
        <Sub id={gatesId} className="text-sm font-semibold">
          Gate results
        </Sub>
        {/* role="list": Safari drops list semantics from styled lists. */}
        {/* eslint-disable-next-line jsx-a11y/no-redundant-roles */}
        <ul role="list" aria-labelledby={gatesId} className="flex flex-wrap gap-x-2 gap-y-1 text-sm">
          {orderGates(payload.gates).map((gate, index) => (
            <li key={gate.gate} className="flex gap-x-2">
              {index > 0 ? <Dot /> : null}
              <span>
                {gateLabel(gate.gate)}: {gateResult(gate, { prStatus: 'open' }).label.toLowerCase()}
              </span>
            </li>
          ))}
        </ul>
      </div>
      <div className="grid gap-1">
        <Sub className="text-sm font-semibold">Blocking defects ({payload.blockingDefectCount})</Sub>
        {payload.blockingDefectCount === 0 ? (
          <p className="text-sm">No blocking defects were recorded.</p>
        ) : placement === 'pull-request' ? (
          <details className="rounded-md border border-border px-3">
            <summary className={SUMMARY_ROW}>
              Show the {payload.blockingDefectCount} blocking {payload.blockingDefectCount === 1 ? 'defect' : 'defects'}
            </summary>
            <div className="pb-3">{defects}</div>
          </details>
        ) : (
          defects
        )}
      </div>
    </>
  );
}

/**
 * The quality-gate approval card (Phase 5 ux §7.2): on Approvals (h3, project and pull request linked) and on the pull
 * request page (h2 `decision-heading`, the pull request as text, the defect list collapsed). The reader learns why it
 * stopped, what passed, what blocks and what each choice does before reaching either button. Neither trigger is
 * primary-coloured (U-5).
 */
export function QualityGateCard({
  approvalId,
  project,
  createdAt,
  payload,
  manage,
  nextApprovalId,
  placement,
}: {
  approvalId: string;
  project: { id: string; name: string; status: ProjectStatus };
  createdAt: string;
  payload: QualityGatePayload;
  manage: boolean;
  nextApprovalId: string | null;
  placement: Placement;
}) {
  const onApprovals = placement === 'approvals';
  const Title = onApprovals ? 'h3' : 'h2';
  const Sub = sub(Title);
  const titleId = onApprovals ? `approval-${approvalId}-title` : DECISION_HEADING_ID;
  const pr = payload.pullRequest;
  const sha7 = shortSha(pr.headSha);
  const n = payload.blockingDefectCount;
  const auditListed = payload.blockingDefects.some((defect) => defect.source === 'audit');
  const unreviewed = unreviewedNotice(payload);
  const focusAfter: FocusAfter = onApprovals ? 'next-approval' : 'merge-state';
  const taskHref = `/projects/${project.id}#${taskAnchorId(payload.taskId)}`;
  return (
    <article
      id={`approval-${approvalId}`}
      tabIndex={-1}
      aria-labelledby={titleId}
      className="grid scroll-mt-20 gap-4 rounded-lg border border-border bg-card p-4 outline-none focus:outline-2 focus:outline-offset-2 focus:outline-ring"
    >
      <div className="grid gap-1">
        <div className="flex flex-wrap items-center gap-2">
          <Badge variant="outline">Quality gate</Badge>
          <Title id={titleId} tabIndex={onApprovals ? undefined : -1} className={`${onApprovals ? 'text-base' : 'text-lg'} scroll-mt-20 font-semibold [overflow-wrap:anywhere] outline-none`}>
            Quality gate for “
            {onApprovals ? (
              <Link href={taskHref} className="underline underline-offset-4">
                {payload.taskTitle}
              </Link>
            ) : (
              payload.taskTitle
            )}
            ”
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
          {onApprovals ? (
            <Link href={`/pull-requests/${pr.id}`} aria-label={`Pull request #${pr.number} for “${payload.taskTitle}”`} className="underline underline-offset-4">
              Pull request #{pr.number}
            </Link>
          ) : (
            <span>Pull request #{pr.number}</span>
          )}
          <Dot />
          <span>{AGENT_ROLE_LABELS[payload.role]} task</span>
          <Dot />
          <span>
            Requested <time dateTime={createdAt}>{formatDateTime(createdAt)}</time>
          </span>
          <Dot />
          <Sha sha={pr.headSha} full />
          {project.status !== 'active' ? <ProjectStatusBadge status={project.status} /> : null}
        </p>
      </div>
      {project.status === 'paused' ? (
        <Alert variant="info" role="note">
          This project is paused. If you accept, the merge waits until it’s resumed.
        </Alert>
      ) : null}
      <QualityGateSummary payload={payload} headingLevel={Sub} placement={placement} />
      <div className="grid gap-1">
        <Sub className="text-sm font-semibold">What each choice does</Sub>
        <dl className="grid gap-2 text-sm">
          <div>
            <dt className="font-medium">Accept and merge</dt>
            <dd className="max-w-prose">
              {unreviewed ? <span className="font-medium">{unreviewed} </span> : null}
              {n > 0 ? `The ${n} listed ${n === 1 ? 'defect is' : 'defects are'} marked accepted with your reason. ` : null}
              The task runs again and merges commit <code className={MONO}>{sha7}</code> with no new model call. If <Target name={payload.targetBranch} /> has moved, install, build, lint and test run again first.
              {auditListed ? ' Accepted dependency advisories stay accepted for this repository.' : null}
            </dd>
          </div>
          <div>
            <dt className="font-medium">Reject</dt>
            <dd className="max-w-prose">
              The pull request closes without merging, its open defects are marked obsolete, and the task fails. An owner or admin can retry the task later; it
              starts over from {payload.targetBranch ? (
                <>
                  the latest <Target name={payload.targetBranch} />
                </>
              ) : (
                'the latest commit of the target branch'
              )}{' '}
              and runs its model calls again.
            </dd>
          </div>
        </dl>
      </div>
      <p className={`${PROSE} text-muted-foreground`}>
        Defect titles come from the review agents and scanners; the system decided which ones block. Read the findings before deciding.
        {onApprovals ? (
          <>
            {' '}
            <Link href={`/pull-requests/${pr.id}#reviews-heading`} className="underline underline-offset-4">
              Read the reviews on pull request #{pr.number}
            </Link>
          </>
        ) : null}
      </p>
      {manage ? (
        <QualityGateActions
          approvalId={approvalId}
          projectId={project.id}
          pullRequestId={pr.id}
          pullRequestNumber={pr.number}
          taskTitle={payload.taskTitle}
          defectCount={n}
          unreviewed={unreviewed}
          nextApprovalId={nextApprovalId}
          focusAfter={focusAfter}
          targetBranch={payload.targetBranch ?? null}
        />
      ) : (
        <p className="text-sm">An owner or admin can accept or reject this quality gate.</p>
      )}
    </article>
  );
}
