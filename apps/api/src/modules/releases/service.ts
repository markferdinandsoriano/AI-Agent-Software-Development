import { type ArtifactReader, ArtifactStoreError } from '@aico/artifact-store';
import { Prisma, type PrismaClient } from '@aico/database';
import { createReleaseTask } from '@aico/orchestration/control';
import {
  AUDIT_ACTIONS,
  type CheckRun,
  type CreateReleaseResponse,
  DEFECT_STATUSES,
  type ProductionAskedBecause,
  releaseChangelogSchema,
  type ReleaseDetail,
  type ReleaseListQuery,
  type ReleaseListResponse,
  type ReleasePhase,
  releasePolicySnapshotSchema,
  type ReleaseReport,
  type ReleaseReportQuery,
  releaseReportFilename,
  releaseReportSchema,
  type ReleaseReview,
  type ReleaseSummary,
  type ReleaseVerdict,
  type RunFailureDetail,
  type ReviewVerdict,
  type Severity,
} from '@aico/shared';
import type { FastifyBaseLogger } from 'fastify';
import { recordAudit } from '../../lib/audit.ts';
import { runControl } from '../../lib/control.ts';
import { AppError, notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import { type Exhaustion, loadExhaustion, releaseWaitingFor } from '../../lib/usage-windows.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { deploymentInclude, toDeployment } from '../deployments/mappers.ts';
import { formatUsd } from '../projects/mappers.ts';
import { renderReleaseReportMarkdown } from './report-markdown.ts';

/**
 * Phase 6 releases (REQ-102–REQ-104, REQ-94): organization-scoped reads of the database the worker writes. A foreign
 * `projectId` filter yields an empty page; a foreign id → 404. Reasons are null for Viewers.
 */

const summaryInclude = {
  project: { select: { id: true, name: true, status: true } },
  currentIn: { select: { name: true } },
} as const;
type SummaryRow = Prisma.ReleaseGetPayload<{ include: typeof summaryInclude }>;

function toSummary(row: SummaryRow, exhaustion: Exhaustion | null = null): ReleaseSummary {
  return {
    id: row.id,
    project: row.project,
    taskId: row.taskId,
    version: row.version,
    candidate: row.candidate,
    tag: row.tag,
    finalTag: row.finalTag,
    status: row.status,
    phase: row.phase as ReleasePhase | null,
    waitingFor: releaseWaitingFor(row, exhaustion),
    commitSha: row.commitSha,
    commitShort: row.commitSha.slice(0, 7),
    verdict: row.verdict as ReleaseVerdict | null,
    inProduction: row.currentIn.some((e) => e.name === 'production'),
    onStaging: row.currentIn.some((e) => e.name === 'staging'),
    imageAvailable: row.imageId !== null && row.imageRemovedAt === null,
    fixRound: row.fixRound,
    failureDetail: row.failureDetail as RunFailureDetail | null,
    releasedAt: row.releasedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** GET /releases (VIEWER): newest first. */
export async function listReleases(prisma: PrismaClient, ctx: OrgContext, query: ReleaseListQuery): Promise<ReleaseListResponse> {
  const rows = await prisma.release.findMany({
    where: {
      organizationId: ctx.organizationId,
      ...(query.projectId ? { projectId: query.projectId } : {}),
      ...(query.status ? { status: { in: query.status } } : {}),
      ...(query.cursor ? { id: { lt: query.cursor } } : {}),
    },
    include: summaryInclude,
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit);
  // Phase 7 (REQ-47): one window query, only when a listed release waits for a usage window.
  const exhaustion = page.items.some((r) => r.phase === 'waiting_for_usage_window') ? await loadExhaustion(prisma) : null;
  return { items: page.items.map((row) => toSummary(row, exhaustion)), nextCursor: page.nextCursor };
}

const SEVERITY_ORDER: Record<Severity, number> = { critical: 0, high: 1, medium: 2, low: 3 };

function severityCounts(value: Prisma.JsonValue): Record<Severity, number> {
  const counts = { critical: 0, high: 0, medium: 0, low: 0 };
  if (value && typeof value === 'object' && !Array.isArray(value)) {
    for (const key of Object.keys(counts) as Severity[]) {
      const n = (value as Record<string, unknown>)[key];
      if (typeof n === 'number' && Number.isInteger(n) && n >= 0) counts[key] = n;
    }
  }
  return counts;
}

const reviewInclude = { run: { select: { agent: { select: { id: true, name: true } } } } } as const;
type ReviewRow = Prisma.ReleaseReviewGetPayload<{ include: typeof reviewInclude }>;

export function toReleaseReview(row: ReviewRow): ReleaseReview {
  return {
    id: row.id,
    releaseId: row.releaseId,
    kind: row.kind,
    candidate: row.candidate,
    verdict: row.verdict,
    counts: severityCounts(row.counts),
    summary: row.summary,
    skipReason: row.skipReason === 'policy_off' ? 'policy_off' : null,
    runId: row.runId,
    agent: row.run?.agent ?? null,
    hasDocument: row.documentKey !== null,
    createdAt: row.createdAt.toISOString(),
  };
}

/** The staging verification of a candidate, as in the release report and the production approval payload. */
function verificationOf(
  deployments: { action: string; status: string; failureDetail: string | null; releaseId: string | null; environment: { name: string } }[],
  checkRuns: { step: string; status: string }[],
  reviews: { kind: string; verdict: ReviewVerdict }[],
  releaseId: string,
): ReleaseDetail['verification'] {
  const staging = [...deployments].reverse().find((d) => d.environment.name === 'staging' && d.action === 'deploy' && d.releaseId === releaseId);
  const failed = staging && (staging.status === 'failed' || staging.status === 'rolled_back');
  const smoke = [...checkRuns].reverse().find((c) => c.step === 'smoke');
  return {
    health: !staging ? 'not_run' : failed && staging.failureDetail === 'health_failed' ? 'failed' : 'passed',
    probes: !staging || (failed && staging.failureDetail === 'health_failed') ? 'not_run' : failed && staging.failureDetail === 'probes_failed' ? 'failed' : 'passed',
    smoke: !smoke ? 'not_run' : smoke.status === 'passed' ? 'passed' : smoke.status === 'skipped' ? 'skipped' : 'failed',
    securityReview: [...reviews].reverse().find((r) => r.kind === 'security_readiness')?.verdict ?? null,
    qaVerification: [...reviews].reverse().find((r) => r.kind === 'qa_verification')?.verdict ?? null,
  };
}

/** GET /releases/:id (VIEWER): one query per related table, never per item. */
export async function getRelease(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<ReleaseDetail> {
  const row = await prisma.release.findFirst({
    where: { id, organizationId: ctx.organizationId },
    include: { ...summaryInclude, repository: { select: { id: true, name: true, provider: true, externalUrl: true, targetBranch: true } } },
  });
  if (!row) throw notFound('Release');
  const [checkRuns, reviews, defectCells, defects, deployments, approval, reports] = await Promise.all([
    prisma.checkRun.findMany({ where: { releaseId: row.id }, orderBy: [{ createdAt: 'asc' }, { id: 'asc' }] }),
    prisma.releaseReview.findMany({ where: { releaseId: row.id }, include: reviewInclude, orderBy: { id: 'asc' } }),
    prisma.defect.groupBy({ by: ['status', 'severity', 'blocking'], where: { releaseId: row.id }, _count: { _all: true } }),
    prisma.defect.findMany({
      where: { releaseId: row.id },
      select: { id: true, source: true, severity: true, category: true, title: true, path: true, line: true, status: true, blocking: true, remediable: true, releaseReviewId: true, createdAt: true },
      take: 1000,
    }),
    prisma.deployment.findMany({ where: { releaseId: row.id }, include: deploymentInclude, orderBy: { id: 'asc' } }),
    // The pipeline's production approval for this candidate (subject: the release task).
    prisma.approval.findFirst({
      where: { organizationId: ctx.organizationId, kind: 'production_release', subjectType: 'task', subjectId: row.taskId, payload: { path: ['releaseId'], equals: row.id } },
      include: { decidedBy: { select: { id: true, name: true } } },
      orderBy: { id: 'desc' },
    }),
    prisma.releaseReport.findMany({ where: { releaseId: row.id }, orderBy: { version: 'asc' } }),
  ]);
  const reviewRunIds = reviews.flatMap((r) => (r.runId ? [r.runId] : []));
  const cost = reviewRunIds.length === 0 ? null : await prisma.costRecord.aggregate({ where: { runId: { in: reviewRunIds } }, _sum: { costUsd: true } });
  const byStatus = Object.fromEntries(DEFECT_STATUSES.map((s) => [s, 0])) as ReleaseDetail['defectCounts']['byStatus'];
  const openBySeverity = { critical: 0, high: 0, medium: 0, low: 0 };
  let blockingOpen = 0;
  for (const cell of defectCells) {
    byStatus[cell.status] += cell._count._all;
    if (cell.status === 'open') {
      openBySeverity[cell.severity] += cell._count._all;
      if (cell.blocking) blockingOpen += cell._count._all;
    }
  }
  const sortedDefects = [...defects]
    .sort((a, b) => Number(b.blocking) - Number(a.blocking) || SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity] || (a.id < b.id ? -1 : 1))
    .slice(0, 100);
  const policy = releasePolicySnapshotSchema.safeParse(row.policy);
  const changelog = releaseChangelogSchema.safeParse(row.changelog);
  const askedBecause = (approval?.payload as { askedBecause?: ProductionAskedBecause } | null)?.askedBecause ?? 'always';
  return {
    ...toSummary(row, row.phase === 'waiting_for_usage_window' ? await loadExhaustion(prisma) : null),
    repository: { id: row.repository.id, name: row.repository.name, provider: row.repository.provider, externalUrl: row.repository.externalUrl?.startsWith('https://') ? row.repository.externalUrl : null, targetBranch: row.repository.targetBranch },
    baseReleaseId: row.baseReleaseId,
    changelog: changelog.success ? changelog.data : { entries: [], totalCount: 0 },
    policy: policy.success ? policy.data : null,
    checkRuns: checkRuns.map(
      (c): CheckRun => ({
        id: c.id,
        step: c.step,
        status: c.status,
        headSha: c.headSha,
        durationMs: c.durationMs,
        exitCode: c.exitCode,
        summary: c.summary,
        trigger: c.trigger as CheckRun['trigger'],
        timeoutSeconds: c.timeoutSeconds,
        stepLimitSeconds: c.stepLimitSeconds,
        logSizeBytes: c.logSizeBytes,
        logTruncated: c.logTruncated,
        createdAt: c.createdAt.toISOString(),
      }),
    ),
    image: {
      imageId: row.imageId,
      imageRef: row.imageRef,
      sizeBytes: row.imageSizeBytes,
      removedAt: row.imageRemovedAt?.toISOString() ?? null,
      hasManifest: row.manifestKey !== null,
    },
    reviews: reviews.map(toReleaseReview),
    verification: verificationOf(deployments, checkRuns, reviews, row.id),
    defectCounts: { byStatus, openBySeverity, blockingOpen },
    defects: sortedDefects.map((d) => ({ ...d, createdAt: d.createdAt.toISOString() })),
    deployments: deployments.map((d) => toDeployment(d, ctx)),
    approval: approval
      ? {
          id: approval.id,
          status: approval.status,
          askedBecause,
          decidedBy: approval.decidedBy,
          decidedAt: approval.decidedAt?.toISOString() ?? null,
          reason: ctx.role === 'VIEWER' ? null : approval.reason,
          createdAt: approval.createdAt.toISOString(),
        }
      : null,
    reports: reports.map((r) => ({ id: r.id, version: r.version, stage: r.stage === 'final' ? 'final' : 'verification', sizeBytes: r.documentSizeBytes, createdAt: r.createdAt.toISOString() })),
    cost: { reviewUsd: formatUsd(cost?._sum.costUsd ?? new Prisma.Decimal(0)) },
  };
}

/** Viewers never see decision or deployment reasons (REQ-94): null in JSON, "(hidden)" in Markdown. */
function redactReport(report: ReleaseReport): ReleaseReport {
  return {
    ...report,
    quality: { ...report.quality, acceptedRisks: report.quality.acceptedRisks.map((r) => ({ ...r, reason: null })) },
    approvals: report.approvals.map((a) => ({ ...a, reason: null })),
    deployments: report.deployments.map((d) => ({ ...d, reason: null })),
  };
}

/** GET /releases/:id/report (VIEWER): the sha256-verified document, latest version by default, JSON or Markdown. */
export async function getReleaseReport(
  prisma: PrismaClient,
  store: ArtifactReader,
  log: FastifyBaseLogger,
  ctx: OrgContext,
  id: string,
  query: ReleaseReportQuery,
): Promise<{ body: string; contentType: string; filename: string }> {
  const release = await prisma.release.findFirst({ where: { id, organizationId: ctx.organizationId }, select: { id: true, version: true, candidate: true, project: { select: { name: true } } } });
  if (!release) throw notFound('Release');
  const report = await prisma.releaseReport.findFirst({
    where: { releaseId: release.id, ...(query.version ? { version: query.version } : {}) },
    orderBy: { version: 'desc' },
  });
  if (!report) throw notFound('Release report');
  let document: ReleaseReport;
  try {
    const bytes = await store.get(report.documentKey, report.documentSha256, { expectedSize: report.documentSizeBytes });
    document = releaseReportSchema.parse(JSON.parse(bytes.toString('utf8')));
  } catch (error) {
    log.error({ releaseReportId: report.id, organizationId: ctx.organizationId, code: error instanceof ArtifactStoreError ? error.code : 'unreadable' }, 'Release report unavailable');
    throw new AppError(500, 'ARTIFACT_UNAVAILABLE', 'This report cannot be shown: its stored content is missing or failed its integrity check.');
  }
  const visible = ctx.role === 'VIEWER' ? redactReport(document) : document;
  const filename = releaseReportFilename({ projectName: release.project.name, version: release.version, candidate: release.candidate, reportVersion: report.version, format: query.format });
  return query.format === 'md'
    ? { body: renderReleaseReportMarkdown(visible, { hideReasons: ctx.role === 'VIEWER' }), contentType: 'text/markdown; charset=utf-8', filename }
    : { body: JSON.stringify(visible, null, 2), contentType: 'application/json; charset=utf-8', filename };
}

/** POST /projects/:id/releases (ADMIN, REQ-19): the release task of a project that has none, audited. */
export async function createRelease(prisma: PrismaClient, ctx: OrgContext, projectId: string, ip: string | null): Promise<CreateReleaseResponse> {
  return prisma.$transaction(async (tx) => {
    const project = await tx.project.findFirst({ where: { id: projectId, organizationId: ctx.organizationId }, select: { id: true } });
    if (!project) throw notFound('Project');
    const result = await runControl(() => createReleaseTask(tx, { organizationId: ctx.organizationId, projectId }));
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.RELEASE_CREATED_MANUALLY,
      targetType: 'task',
      targetId: result.taskId,
      metadata: { projectId, projectName: result.projectName, taskId: result.taskId, projectReopened: result.projectReopened },
      ip,
    });
    return { taskId: result.taskId };
  });
}
