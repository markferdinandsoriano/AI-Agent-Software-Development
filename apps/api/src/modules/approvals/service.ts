import type { Prisma, PrismaClient } from '@aico/database';
import { decideApproval } from '@aico/orchestration/control';
import {
  type Approval,
  type ApprovalListQuery,
  type ApprovalListResponse,
  type ApprovalStatus,
  AUDIT_ACTIONS,
  projectPlanPayloadSchema,
  technicalPlanPayloadSchema,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { runControl } from '../../lib/control.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';

const approvalInclude = { decidedBy: { select: { id: true, name: true } } } as const;
type ApprovalRow = Prisma.ApprovalGetPayload<{ include: typeof approvalInclude }>;
type Db = PrismaClient | Prisma.TransactionClient;

async function toApprovals(db: Db, ctx: OrgContext, rows: ApprovalRow[]): Promise<Approval[]> {
  const projects = await db.project.findMany({
    where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((row) => row.subjectId))] } },
    select: { id: true, name: true, status: true },
  });
  const byId = new Map(projects.map((project) => [project.id, project]));
  return rows.map((row) => {
    const project = byId.get(row.subjectId);
    if (!project) throw new Error(`Approval ${row.id} has no project in its organization`);
    // The payload is a snapshot written by the orchestrator; parse it by kind so a malformed row can never leak extra keys.
    const base = {
      id: row.id,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      project,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      reason: row.reason,
    };
    return row.kind === 'technical_plan'
      ? { ...base, kind: 'technical_plan' as const, payload: technicalPlanPayloadSchema.parse(row.payload) }
      : { ...base, kind: 'project_plan' as const, payload: projectPlanPayloadSchema.parse(row.payload) };
  });
}

const DECIDED: ApprovalStatus[] = ['approved', 'rejected', 'cancelled'];

/**
 * Pending approvals first (oldest first, so the longest-waiting plan is on top), then decided ones newest first.
 * The cursor is the last item's id; its status tells which part of the list to continue (REQ-15).
 */
export async function listApprovals(prisma: PrismaClient, ctx: OrgContext, query: ApprovalListQuery): Promise<ApprovalListResponse> {
  const scope = { organizationId: ctx.organizationId };
  const pendingCount = await prisma.approval.count({ where: { ...scope, status: 'pending' } });
  const cursor = query.cursor
    ? await prisma.approval.findFirst({ where: { ...scope, id: query.cursor }, select: { id: true, status: true } })
    : null;
  if (query.cursor && !cursor) return { items: [], nextCursor: null, pendingCount };

  const take = query.limit + 1;
  const rows: ApprovalRow[] = [];
  const wantPending = query.status === undefined || query.status === 'pending';
  const decidedStatuses = query.status === undefined ? DECIDED : query.status === 'pending' ? [] : [query.status];
  if (wantPending && (!cursor || cursor.status === 'pending')) {
    rows.push(
      ...(await prisma.approval.findMany({
        where: { ...scope, status: 'pending', ...(cursor ? { id: { gt: cursor.id } } : {}) },
        include: approvalInclude,
        orderBy: { id: 'asc' },
        take,
      })),
    );
  }
  if (decidedStatuses.length > 0 && rows.length < take) {
    const continueDecided = cursor && cursor.status !== 'pending';
    rows.push(
      ...(await prisma.approval.findMany({
        where: { ...scope, status: { in: decidedStatuses }, ...(continueDecided ? { id: { lt: cursor.id } } : {}) },
        include: approvalInclude,
        orderBy: { id: 'desc' },
        take: take - rows.length,
      })),
    );
  }
  const page = toPage(rows, query.limit);
  return { items: await toApprovals(prisma, ctx, page.items), nextCursor: page.nextCursor, pendingCount };
}

/**
 * Approve or reject a plan (REQ-15) through the orchestration control, audited when it changed. The rejection
 * text is stored as `rejectionReason` in the audit metadata, which the viewer allowlist excludes.
 */
export async function decide(
  prisma: PrismaClient,
  ctx: OrgContext,
  approvalId: string,
  decision: { decision: 'approve' } | { decision: 'reject'; reason: string },
  ip: string | null,
): Promise<Approval> {
  return prisma.$transaction(async (tx) => {
    const result = await runControl(() =>
      decideApproval(tx, {
        organizationId: ctx.organizationId,
        approvalId,
        userId: ctx.userId,
        decision: decision.decision,
        reason: decision.decision === 'reject' ? decision.reason : undefined,
      }),
    );
    if (result.changed) {
      const project = await tx.project.findUniqueOrThrow({ where: { id: result.projectId }, select: { name: true } });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: decision.decision === 'approve' ? AUDIT_ACTIONS.APPROVAL_APPROVED : AUDIT_ACTIONS.APPROVAL_REJECTED,
        targetType: 'approval',
        targetId: approvalId,
        metadata: { projectId: result.projectId, projectName: project.name, ...(decision.decision === 'reject' ? { rejectionReason: decision.reason } : {}) },
        ip,
      });
    }
    const row = await tx.approval.findUniqueOrThrow({ where: { id: approvalId }, include: approvalInclude });
    const [approval] = await toApprovals(tx, ctx, [row]);
    if (!approval) throw new Error('Approval vanished inside its transaction');
    return approval;
  });
}
