import type { Metadata } from 'next';
import Link from 'next/link';
import { notFound } from 'next/navigation';
import { DEFAULT_RELEASE_POLICY, hasAtLeastRole, nextWindowStart } from '@aico/shared';
import { Badge } from '@aico/ui';
import { PRODUCTION_DECISION_HEADING_ID, ProductionReleaseCard } from '@/components/approvals/production-release-card';
import { DeployDialog } from '@/components/environments/action-dialogs';
import { ProductionDeployNotes, StagingDeployNote } from '@/components/environments/deploy-notes';
import { HashFocus } from '@/components/artifacts/anchor';
import { LiveLine } from '@/components/live/live-line';
import { LiveRegion } from '@/components/live/live-region';
import { Dot } from '@/components/quality/parts';
import { LINK, ReleaseStatusBadge } from '@/components/releases/parts';
import { LoopbackWarning } from '@/components/releases/loopback-warning';
import type { ReleaseReviewDocument } from '@/components/releases/release-reviews';
import { AboutRelease, Changelog, ReleaseChecks, ReleaseDefects, ReleaseDeployments, ReleaseImage, ReleaseReport, Section } from '@/components/releases/release-sections';
import { RELEASE_STATUS_HEADING_ID, StagingVerification, WhereItIs } from '@/components/releases/release-status';
import { Sha } from '@/components/repositories/parts';
import { ApiErrorState } from '@/components/states/api-error-state';
import { PageHeader } from '@/components/states/page-header';
import { getPendingApprovals } from '@/lib/data/defects';
import { getOrganizationSettings } from '@/lib/data/organization';
import { getRelease, getReleaseReview, loadEnvironments, loadReleases } from '@/lib/data/releases';
import { deployOptions } from '@/lib/environments/deploy-options';
import { capacityView, isOperationInProgress } from '@/lib/environments/format';
import { servedTag } from '@/lib/environments/group';
import { formatDateTime } from '@/lib/format';
import { canManage, getActiveRole } from '@/lib/permissions';
import { taskAnchorId } from '@/lib/projects/format';

import { formatUtcSlot, opensNow } from '@/lib/releases/windows';
import { getMe } from '@/lib/session';

type Props = { params: Promise<{ releaseId: string }> };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { releaseId } = await params;
  if (!UUID.test(releaseId)) return { title: 'Release not found' };
  const result = await getRelease(releaseId);
  return { title: result.ok ? `${result.data.finalTag ?? result.data.tag} of ${result.data.project.name}` : 'Release' };
}

/**
 * Release detail (Phase 6 ux §5): where it is and whether it needs a decision first, then the evidence a decider reads
 * (verification, defects), the downloadable record, then the facts that matter when something went wrong (changelog,
 * checks, image, deployments). Review documents are fetched one by one so each fails on its own.
 */
export default async function ReleasePage({ params }: Props) {
  const { releaseId } = await params;
  if (!UUID.test(releaseId)) notFound();
  const [me, result, settings] = await Promise.all([getMe(), getRelease(releaseId), getOrganizationSettings()]);
  if (!result.ok) {
    if (result.error.status === 404) notFound();
    return (
      <>
        <LiveRegion scope="release" releaseId={releaseId} projectId={undefined} snapshot={null} />
        <ApiErrorState as="h1" error={result.error} />
      </>
    );
  }
  const release = result.data;
  const pendingApproval = release.approval?.status === 'pending';
  const [environments, siblings, pending, ...reviewDocs] = await Promise.all([
    loadEnvironments(release.project.id),
    loadReleases({ projectId: release.project.id }, 100),
    pendingApproval ? getPendingApprovals() : Promise.resolve(null),
    ...release.reviews.filter((review) => review.hasDocument).map((review) => getReleaseReview(review.id)),
  ]);
  const docs: Record<string, ReleaseReviewDocument> = {};
  release.reviews
    .filter((review) => review.hasDocument)
    .forEach((review, index) => {
      const doc = reviewDocs[index];
      if (doc) docs[review.id] = doc.ok ? { ok: true, data: doc.data } : { ok: false, error: doc.error };
    });
  const role = getActiveRole(me);
  const manage = role !== undefined && canManage(role);
  const viewer = !manage;
  const policy = settings.ok ? settings.data.releasePolicy : DEFAULT_RELEASE_POLICY;
  const envItems = environments.ok ? environments.data.items : [];
  const freeze = environments.ok ? environments.data.freeze : policy.freeze;
  const windowStart = environments.ok ? environments.data.nextWindowStart : nextWindowStart(policy.windows, new Date()).toISOString();
  const staging = envItems.find((env) => env.name === 'staging');
  const production = envItems.find((env) => env.name === 'production');
  const productionTag = servedTag(production?.currentRelease ?? null);
  const all = siblings.ok ? siblings.data.items : [];
  const base = release.baseReleaseId ? all.find((item) => item.id === release.baseReleaseId) : undefined;
  const baseTag = base ? { id: base.id, tag: base.finalTag ?? base.tag } : null;
  const approval = pending?.ok ? pending.data.items.find((item) => item.id === release.approval?.id && item.kind === 'production_release') : undefined;
  const view = environments.ok ? capacityView(environments.data.capacity) : null;
  const displayTag = release.finalTag ?? release.tag;

  // Deploy this release (§5.10): with an image, Staging always, Production for verified or released releases and a
  // role at the policy's approver role or above.
  const deployable = release.imageAvailable && release.image.removedAt === null;
  const productionAllowed = (release.status === 'verified' || release.status === 'released') && role !== undefined && hasAtLeastRole(role, policy.approverRole);
  const targets = [
    {
      name: 'staging' as const,
      environmentId: staging?.id ?? null,
      options: deployOptions([release], 'staging', staging?.currentRelease?.id ?? null),
      currentTag: staging?.currentRelease?.tag ?? null,
      notes: <StagingDeployNote currentTag={staging?.currentRelease?.tag ?? null} />,
      busy: isOperationInProgress(staging?.activeDeployment?.status),
    },
    ...(productionAllowed
      ? [
          {
            name: 'production' as const,
            environmentId: production?.id ?? null,
            options: deployOptions([release], 'production', production?.currentRelease?.id ?? null),
            currentTag: productionTag,
            notes: <ProductionDeployNotes currentTag={productionTag} freeze={freeze} windows={policy.windows} nextWindowStart={windowStart} approverRole={policy.approverRole} />,
            busy: isOperationInProgress(production?.activeDeployment?.status),
          },
        ]
      : []),
  ].filter((target) => !target.busy && target.options.some((option) => !(option.current && target.name === 'production')));
  const deployAction =
    manage && deployable && targets.length > 0 ? (
      <DeployDialog
        projectId={release.project.id}
        projectName={release.project.name}
        approverRole={policy.approverRole}
        preselectedReleaseId={release.id}
        focusAfterId={RELEASE_STATUS_HEADING_ID}
        triggerLabel="Deploy this release…"
        targets={targets}
      />
    ) : null;
  const productionNote =
    manage && deployable && !productionAllowed && release.status !== 'verified' && release.status !== 'released'
      ? 'Production takes verified releases only.'
      : manage && deployable && !productionAllowed
        ? 'Only owners deploy to production in this organization.'
        : null;
  const environmentUrls = [
    ...envItems.filter((env) => env.currentRelease?.id === release.id).map((env) => env.url),
    approval?.kind === 'production_release' ? approval.payload.stagingUrl : null,
  ];
  const rolledBack = release.deployments.find((d) => d.environmentName === 'production' && d.release?.id === release.id && d.status === 'rolled_back');
  const blocking = (kind: string) => {
    const review = release.reviews.find((r) => r.kind === kind && r.candidate === release.candidate);
    if (!review || !release.policy) return 0;
    const order = ['critical', 'high', 'medium', 'low'] as const;
    return order.slice(0, order.indexOf(release.policy.blockSeverity) + 1).reduce((sum, s) => sum + review.counts[s], 0);
  };
  const snapshot = {
    tag: release.tag,
    finalTag: release.finalTag,
    status: release.status,
    phase: release.phase,
    approval: release.approval ? { status: release.approval.status, decidedBy: release.approval.decidedBy?.name ?? null } : null,
    reviews: { security: release.verification.securityReview, qa: release.verification.qaVerification },
    securityBlocking: blocking('security_readiness'),
    qaBlocking: blocking('qa_verification'),
    inProduction: release.inProduction,
    rolledBackTo: rolledBack ? (rolledBack.fromRelease?.tag ?? 'nothing') : null,
    freezeActive: freeze.active,
  };
  const phaseContext = {
    freezeActive: freeze.active,
    freezeReason: freeze.reason,
    nextWindow: opensNow(windowStart) ? null : formatUtcSlot(windowStart),
    fixRound: release.fixRound + 1,
    maxFixRounds: release.policy?.maxFixRounds ?? null,
    capacity: view?.waiting,
    sha7: release.commitShort,
    previousTag: productionTag,
    finalTag: `v${release.version}`,
    securityReview: release.policy?.securityReview ?? true,
    qaVerification: release.policy?.qaVerification ?? true,
    approverRole: policy.approverRole,
    askedBecause: release.approval?.askedBecause ?? null,
    // Only the open-blocking count is known here; the accepted_risk sentence then names every kind of risk (V-29).
    askedCount: release.approval?.askedBecause === 'open_release_defects' ? release.defectCounts.blockingOpen : 0,
  };

  return (
    <>
      <LiveRegion scope="release" releaseId={release.id} projectId={release.project.id} snapshot={snapshot} />
      <PageHeader
        wrapTitle
        title={displayTag}
        description={
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <ReleaseStatusBadge status={release.status} />
            {release.inProduction ? <span className="font-medium text-foreground">In production</span> : null}
            <Dot />
            <span className="[overflow-wrap:anywhere]">
              Project:{' '}
              <Link href={`/projects/${release.project.id}`} className="underline underline-offset-4">
                {release.project.name}
              </Link>
            </span>
            <Dot />
            <Sha sha={release.commitSha} full />
            <Dot />
            <span>
              Cut <time dateTime={release.createdAt}>{formatDateTime(release.createdAt)}</time>
            </span>
            {release.finalTag ? (
              <>
                <Dot />
                <span>
                  candidate {release.candidate}, tag <code className="font-mono text-xs">{release.tag}</code>
                </span>
              </>
            ) : null}
          </span>
        }
        actions={deployAction}
      />
      <div className="grid gap-8">
        <HashFocus />
        <LiveLine className="-mt-6" />
        <LoopbackWarning urls={environmentUrls} />
        {productionNote && deployAction ? <p className="-mt-4 text-sm text-muted-foreground">{productionNote}</p> : null}
        <WhereItIs release={release} environments={envItems} phaseContext={phaseContext} productionTag={productionTag} manage={manage} />
        {approval?.kind === 'production_release' ? (
          <section aria-labelledby={PRODUCTION_DECISION_HEADING_ID}>
            <ProductionReleaseCard
              approvalId={approval.id}
              project={approval.project}
              createdAt={approval.createdAt}
              payload={approval.payload}
              decisionBlockedReason={approval.decisionBlockedReason}
              role={role}
              userId={me.ok ? me.data.user.id : null}
              nextApprovalId={null}
              placement="release"
              freeze={freeze}
              windows={policy.windows}
              nextWindowStart={windowStart}
              currentProductionTag={productionTag}
              environmentId={approval.deployment?.environmentId ?? null}
            />
          </section>
        ) : pendingApproval ? (
          <section aria-labelledby={PRODUCTION_DECISION_HEADING_ID} className="grid gap-2">
            <h2 id={PRODUCTION_DECISION_HEADING_ID} tabIndex={-1} className="text-lg font-semibold outline-none">
              Decision
            </h2>
            <p className="text-sm">
              This release waits for a production decision.{' '}
              <Link href={`/approvals#approval-${release.approval?.id ?? ''}`} className={LINK}>
                {manage ? 'Go to the decision' : 'View the decision'}
              </Link>
            </p>
          </section>
        ) : null}
        <StagingVerification release={release} docs={docs} stagingTagBefore={null} />
        <ReleaseDefects release={release} />
        <ReleaseReport release={release} viewer={viewer} />
        <Changelog release={release} baseTag={baseTag} />
        <ReleaseChecks release={release} templateSkipsSmoke={release.verification.smoke === 'skipped'} />
        <ReleaseImage release={release} />
        <ReleaseDeployments release={release} viewer={viewer} />
        {release.approval && release.approval.status !== 'pending' ? (
          <Section id="production-approval" title="Production approval">
            <p className="flex flex-wrap items-center gap-2 text-sm">
              <Badge variant="outline">Production release</Badge>
              <Badge variant={release.approval.status === 'approved' ? 'success' : release.approval.status === 'rejected' ? 'destructive' : 'neutral'}>
                {release.approval.status === 'approved' ? 'Approved' : release.approval.status === 'rejected' ? 'Rejected' : 'Withdrawn'}
              </Badge>
              {release.approval.status === 'cancelled' ? (
                <span>Withdrawn{release.approval.decidedAt ? ` ${formatDateTime(release.approval.decidedAt)}` : ''} before a decision.</span>
              ) : (
                <span>
                  {release.approval.status === 'approved' ? 'Approved' : 'Rejected'} by {release.approval.decidedBy?.name ?? 'someone'}
                  {release.approval.decidedAt ? ` · ${formatDateTime(release.approval.decidedAt)}` : ''}
                </span>
              )}
            </p>
            {release.approval.reason ? (
              <p className="text-sm">
                Reason: <span className="whitespace-pre-wrap [overflow-wrap:anywhere]">{release.approval.reason}</span>
              </p>
            ) : null}
            <Link href={`/approvals#approval-${release.approval.id}`} className={`w-fit text-sm ${LINK}`}>
              View what was decided
            </Link>
          </Section>
        ) : null}
        <AboutRelease release={release} previous={baseTag} testTransport={false} />
        <p className="flex flex-wrap gap-x-4 text-sm">
          <Link href={`/releases?projectId=${release.project.id}`} className={LINK}>
            All releases of {release.project.name}
          </Link>
          <Link href={`/environments?projectId=${release.project.id}`} className={LINK}>
            Environments
          </Link>
          <Link href={`/projects/${release.project.id}#${taskAnchorId(release.taskId)}`} className={LINK}>
            Project
          </Link>
        </p>
      </div>
    </>
  );
}
