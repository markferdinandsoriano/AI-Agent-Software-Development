import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { z } from 'zod';
import type { DefectListResponse, PullRequestDetail } from '@aico/shared';
import { QualityGateCard } from '@/components/approvals/quality-gate-card';
import { HashFocus } from '@/components/artifacts/anchor';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { CheckHistorySection, ChecksSection } from '@/components/repositories/checks';
import { FilesChanged } from '@/components/repositories/files-changed';
import { LINK, OpenOnGitHub, PullRequestStatusBadge } from '@/components/repositories/parts';
import { PULL_REQUEST_DEFECTS_LIMIT, PullRequestDefects } from '@/components/repositories/pull-request-defects';
import {
  AgentSummary,
  type GateRejection,
  MergeStateSection,
  newerAttempt,
  PrePhase5Notice,
  PullRequestAbout,
} from '@/components/repositories/pull-request-view';
import { QualityGateSection } from '@/components/repositories/quality-gate';
import { type ReviewDocument, ReviewsSection } from '@/components/repositories/reviews';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import type { ApiError } from '@/lib/api/request';
import { getPendingApprovals, getRejectedApprovals, getReview, loadDefects } from '@/lib/data/defects';
import { getPullRequest } from '@/lib/data/repositories';
import { formatDateTime } from '@/lib/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { taskAnchorId } from '@/lib/projects/format';
import { blockingCount, checkRoundsByHead } from '@/lib/quality/gates';
import { getMe } from '@/lib/session';

type Props = { params: Promise<{ pullRequestId: string }> };

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const id = z.uuid().safeParse((await params).pullRequestId);
  const pr = id.success ? await getPullRequest(id.data) : null;
  return { title: pr?.ok ? `#${pr.data.number} ${pr.data.title}` : 'Pull request' };
}

/** At most this many review documents are read per page (Phase 5 analysis §8: two reviewers × four rounds). */
const MAX_REVIEW_DOCUMENTS = 8;

type DefectsResult = { ok: true; data: DefectListResponse } | { ok: false; error: ApiError };

/**
 * Phase 5 reads (U-2): every review document in parallel (each fails on its own), the pull request's defects, the
 * pending quality-gate approval it names, and who rejected its gate when it closed that way.
 */
async function loadQuality(pr: PullRequestDetail) {
  const withDocuments = pr.reviews.filter((review) => review.hasDocument).slice(-MAX_REVIEW_DOCUMENTS);
  const [documents, defects, pending, rejected] = await Promise.all([
    Promise.all(withDocuments.map(async (review) => [review.id, await getReview(review.id)] as const)),
    loadDefects({ pullRequestId: pr.id }, PULL_REQUEST_DEFECTS_LIMIT),
    pr.pendingApprovalId ? getPendingApprovals() : null,
    pr.mergeState === 'closed_gate_rejected' ? getRejectedApprovals() : null,
  ]);
  const docs: Record<string, ReviewDocument> = {};
  for (const [id, result] of documents) docs[id] = result.ok ? { ok: true, data: result.data } : { ok: false, error: result.error };
  const approval = pending?.ok ? pending.data.items.find((item) => item.id === pr.pendingApprovalId && item.kind === 'quality_gate') : undefined;
  const decision = rejected?.ok
    ? rejected.data.items.find((item) => item.kind === 'quality_gate' && item.payload.pullRequest.id === pr.id)
    : undefined;
  const rejection: GateRejection | null = decision ? { name: decision.decidedBy?.name ?? null, at: decision.decidedAt, reason: decision.reason } : null;
  const defectsResult: DefectsResult = defects.ok ? { ok: true, data: defects.data } : { ok: false, error: defects.error };
  return { docs, defects: defectsResult, approval: approval?.kind === 'quality_gate' ? approval : null, rejection };
}

/**
 * One pull request (Phase 4 ux §5, Phase 5 ux §3): the decision first when one is waiting, then merge state, the
 * quality gate, reviews and defects, facts, check history, files changed, and the agent's own account last. Read-only
 * for every role except the quality-gate decision (Owner, Admin).
 */
export default async function PullRequestPage({ params }: Props) {
  const id = z.uuid().safeParse((await params).pullRequestId);
  if (!id.success) notFound();
  const [me, result] = await Promise.all([getMe(), getPullRequest(id.data)]);
  if (!result.ok) {
    if (result.error.code === 'NOT_FOUND') notFound();
    return (
      <>
        <LiveRegion scope="pullRequest" pullRequestId={id.data} taskIds={[]} snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const pr = result.data;
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const taskIds = [pr.task.id, ...pr.dependencies.map((dependency) => dependency.id)];
  const quality = pr.prePhase5 ? null : await loadQuality(pr);
  const block = pr.gatePolicy?.blockSeverity;
  const snapshot = {
    mergeState: pr.mergeState,
    baseBranch: pr.baseBranch,
    checks: pr.checkRuns.map((run) => ({ id: run.id, step: run.step, status: run.status, headSha: run.headSha })),
    newestAttempt: newerAttempt(pr)?.number ?? null,
    reviews: pr.reviews.map((review) => ({ id: review.id, kind: review.kind, round: review.round, verdict: review.verdict, blocking: blockingCount(review.counts, block) })),
    blockingOpen: pr.defectCounts.blockingOpen,
    remediationRounds: pr.remediationRounds,
    maxRounds: pr.gatePolicy?.maxRemediationRounds ?? null,
    acceptedBy: pr.acceptedGate ? (pr.acceptedGate.by?.name ?? 'an owner or admin') : null,
    rejectedBy: quality?.rejection?.name ?? null,
  };
  const running = pr.status === 'open' && pr.task.status === 'running';
  const defectRows = quality?.defects.ok ? quality.defects.data.items : [];
  const reviewsShown = pr.reviews.length > 0 || pr.gates.some((gate) => (gate.gate === 'security_review' || gate.gate === 'qa_review') && gate.skipReason !== 'policy_off');

  return (
    <>
      <LiveRegion scope="pullRequest" pullRequestId={pr.id} taskIds={taskIds} projectId={pr.project.id} snapshot={snapshot} />
      <HashFocus />
      <PageHeader
        wrapTitle
        title={pr.title}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <PullRequestStatusBadge status={pr.status} />
            <span aria-hidden="true">·</span>
            <span className="tabular-nums">#{pr.number}</span>
            <span aria-hidden="true">·</span>
            <span className="[overflow-wrap:anywhere]">
              in{' '}
              <Link href={`/repositories/${pr.repository.id}`} className={`font-mono ${LINK}`}>
                {pr.repository.name}
              </Link>
            </span>
            <span aria-hidden="true">·</span>
            <span>
              Opened <time dateTime={pr.createdAt}>{formatDateTime(pr.createdAt)}</time>
            </span>
          </span>
        }
        actions={<OpenOnGitHub provider={pr.repository.provider} url={pr.externalUrl} subject={`pull request #${pr.number}`} className="w-full sm:w-auto" />}
      />
      <div className="grid min-w-0 gap-8">
        <LiveLine className="-mt-6" />
        {pr.prePhase5 ? <PrePhase5Notice pr={pr} /> : null}
        {quality?.approval ? (
          <section aria-labelledby="decision-heading" className="grid gap-3">
            <QualityGateCard
              approvalId={quality.approval.id}
              project={quality.approval.project}
              createdAt={quality.approval.createdAt}
              payload={quality.approval.payload}
              manage={manage}
              nextApprovalId={null}
              placement="pull-request"
            />
          </section>
        ) : null}
        <MergeStateSection pr={pr} manage={manage} rejection={quality?.rejection ?? null} />
        {quality ? <QualityGateSection pr={pr} running={running} defects={defectRows} /> : null}
        {quality && reviewsShown ? <ReviewsSection pr={pr} docs={quality.docs} defects={defectRows} manage={manage} /> : null}
        {quality ? <PullRequestDefects pr={pr} result={quality.defects} /> : null}
        <PullRequestAbout pr={pr} />
        {quality ? (
          <CheckHistorySection checkRuns={pr.checkRuns} pullRequestId={pr.id} prStatus={pr.status} roundsByHead={checkRoundsByHead(pr.checkRuns)} baseBranch={pr.baseBranch} />
        ) : (
          <ChecksSection checkRuns={pr.checkRuns} pullRequestId={pr.id} prStatus={pr.status} running={running} baseBranch={pr.baseBranch} />
        )}
        <section aria-labelledby="files-heading" className="grid min-w-0 gap-3">
          <h2 id="files-heading" className="text-lg font-semibold">
            Files changed ({pr.diffStats.length})
          </h2>
          <FilesChanged stats={pr.diffStats} />
        </section>
        <AgentSummary pr={pr} />
        <p className="flex flex-wrap gap-x-4 text-sm">
          <Link href={`/repositories/${pr.repository.id}`} className={LINK}>
            Back to {pr.repository.name}
          </Link>
          <Link href={`/projects/${pr.project.id}#${taskAnchorId(pr.task.id)}`} className={LINK}>
            View the task on the project page
          </Link>
        </p>
      </div>
    </>
  );
}
