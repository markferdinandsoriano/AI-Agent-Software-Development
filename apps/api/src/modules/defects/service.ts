import type { Prisma, PrismaClient } from '@aico/database';
import { resolveDefect } from '@aico/orchestration/control';
import {
  AUDIT_ACTIONS,
  type Defect,
  type DefectDetail,
  type DefectListQuery,
  type DefectListResponse,
  DEFECT_STATUSES,
  type ResolveDefectBody,
  SECRET_RULE_IDS,
  type SecretRuleId,
  SEVERITIES,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { runControl } from '../../lib/control.ts';
import { notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';

/**
 * Defects (Phase 5, REQ-57–59): organization-scoped reads; an Admin resolves an open non-blocking defect through the
 * orchestration control, audited in the same transaction. Agent- and tool-authored text is data (render as text).
 */

type Db = PrismaClient | Prisma.TransactionClient;

const defectInclude = {
  project: { select: { id: true, name: true } },
  task: { select: { id: true, title: true, delegationKey: true, assigneeRole: true } },
  pullRequest: { select: { id: true, number: true, status: true, baseBranch: true, repository: { select: { targetBranch: true } } } },
  release: { select: { id: true, version: true, candidate: true, tag: true } },
} as const;
type DefectRow = Prisma.DefectGetPayload<{ include: typeof defectInclude }>;

function toDefect(row: DefectRow): Defect {
  return {
    id: row.id,
    project: row.project,
    repositoryId: row.repositoryId,
    task: { id: row.task.id, title: row.task.title, key: row.task.delegationKey, role: row.task.assigneeRole },
    // F4: a null base branch (opened before ADR 0020) is read as the repository's target.
    pullRequest: row.pullRequest
      ? { id: row.pullRequest.id, number: row.pullRequest.number, status: row.pullRequest.status, baseBranch: row.pullRequest.baseBranch ?? row.pullRequest.repository.targetBranch }
      : null,
    reviewId: row.reviewId,
    release: row.release,
    releaseReviewId: row.releaseReviewId,
    source: row.source,
    severity: row.severity,
    category: row.category,
    cwe: row.cwe,
    title: row.title,
    description: row.description,
    recommendation: row.recommendation,
    path: row.path,
    line: row.line,
    blocking: row.blocking,
    remediable: row.remediable,
    status: row.status,
    round: row.round,
    resolvedAt: row.resolvedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/**
 * GET /defects: newest first. Cross-organization filter ids yield an empty page. `counts` are facets over the other
 * filters: by status ignoring the status filter, by severity ignoring the severity filter (never the cursor).
 */
export async function listDefects(prisma: PrismaClient, ctx: OrgContext, query: DefectListQuery): Promise<DefectListResponse> {
  const scope: Prisma.DefectWhereInput = {
    organizationId: ctx.organizationId,
    ...(query.projectId ? { projectId: query.projectId } : {}),
    ...(query.pullRequestId ? { pullRequestId: query.pullRequestId } : {}),
    ...(query.taskId ? { taskId: query.taskId } : {}),
    ...(query.repositoryId ? { repositoryId: query.repositoryId } : {}),
    ...(query.releaseId ? { releaseId: query.releaseId } : {}),
    ...(query.source ? { source: { in: query.source } } : {}),
  };
  const status = query.status ? { status: { in: query.status } } : {};
  const severity = query.severity ? { severity: { in: query.severity } } : {};
  // P-6: one GROUP BY status, severity under the scope; both facets are sums over its cells.
  const [rows, cells] = await Promise.all([
    prisma.defect.findMany({
      where: { ...scope, ...status, ...severity, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
      include: defectInclude,
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    }),
    prisma.defect.groupBy({ by: ['status', 'severity'], where: scope, _count: { _all: true } }),
  ]);
  const byStatus = Object.fromEntries(DEFECT_STATUSES.map((s) => [s, 0])) as DefectListResponse['counts']['byStatus'];
  const bySeverity = Object.fromEntries(SEVERITIES.map((s) => [s, 0])) as DefectListResponse['counts']['bySeverity'];
  for (const cell of cells) {
    // By status ignoring the status filter; by severity ignoring the severity filter.
    if (!query.severity || query.severity.includes(cell.severity)) byStatus[cell.status] += cell._count._all;
    if (!query.status || query.status.includes(cell.status)) bySeverity[cell.severity] += cell._count._all;
  }
  const page = toPage(rows, query.limit);
  return { items: page.items.map(toDefect), nextCursor: page.nextCursor, counts: { byStatus, bySeverity } };
}

async function loadDetail(db: Db, ctx: OrgContext, id: string): Promise<DefectDetail> {
  const row = await db.defect.findFirst({
    where: { id, organizationId: ctx.organizationId },
    include: {
      ...defectInclude,
      repository: { select: { id: true, name: true } },
      run: { select: { id: true, purpose: true } },
      review: { select: { id: true, kind: true, round: true } },
      resolvedBy: { select: { id: true, name: true } },
    },
  });
  if (!row) throw notFound('Defect');
  // Sequential: inside a transaction one client owns one connection.
  const fixedByReview =
    row.status === 'fixed' && row.resolvedByRunId && row.source !== 'audit'
      ? await db.pullRequestReview.findFirst({ where: { organizationId: ctx.organizationId, runId: row.resolvedByRunId }, select: { id: true, round: true } })
      : null;
  const pending =
    row.pullRequestId && row.status === 'open'
      ? await db.approval.findMany({ where: { organizationId: ctx.organizationId, kind: 'quality_gate', status: 'pending', subjectId: row.taskId }, select: { id: true, payload: true } })
      : [];
  const pendingApprovalId = pending.find((a) => (a.payload as { pullRequest?: { id?: unknown } } | null)?.pullRequest?.id === row.pullRequestId)?.id ?? null;
  const secretRuleId = row.source === 'secrets' && row.ruleId && (SECRET_RULE_IDS as readonly string[]).includes(row.ruleId) ? (row.ruleId as SecretRuleId) : null;
  return {
    ...toDefect(row),
    repository: row.repository,
    run: row.run,
    review: row.review,
    fixedByReview,
    resolvedBy: row.resolvedBy,
    // S5-9: decision reasons are hidden from viewers, as in the audit log (decisionReason).
    resolutionReason: ctx.role === 'VIEWER' ? null : row.resolutionReason,
    advisoryUrl: row.source === 'audit' && row.advisoryUrl?.startsWith('https://') ? row.advisoryUrl : null,
    secretRuleId,
    secretPreview: row.source === 'secrets' ? row.preview : null,
    pendingApprovalId,
  };
}

export function getDefect(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<DefectDetail> {
  return loadDetail(prisma, ctx, id);
}

/**
 * POST /defects/:id/resolution (ADMIN, REQ-59): the control decides (409 DEFECT_DECIDED_BY_APPROVAL for a blocking
 * defect, 409 CONFLICT `defect_already_resolved` for another status, a no-op for the same one); the audit row
 * `defect.resolved` is written in the same transaction, the reason as `decisionReason` (hidden from viewers).
 */
export async function resolve(prisma: PrismaClient, ctx: OrgContext, id: string, body: ResolveDefectBody, ip: string | null): Promise<DefectDetail> {
  return prisma.$transaction(async (tx) => {
    const result = await runControl(() =>
      resolveDefect(tx, { organizationId: ctx.organizationId, defectId: id, userId: ctx.userId, status: body.status, reason: body.reason }),
    );
    if (result.changed) {
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.DEFECT_RESOLVED,
        targetType: 'defect',
        targetId: id,
        metadata: { projectId: result.projectId, status: body.status, severity: result.severity, source: result.source, decisionReason: body.reason },
        ip,
      });
    }
    return loadDetail(tx, ctx, id);
  });
}
