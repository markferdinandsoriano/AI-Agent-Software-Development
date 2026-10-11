import type { Prisma, PrismaClient } from '@aico/database';
import { decideApproval, productionDecisionBlocks } from '@aico/orchestration/control';
import {
  type Approval,
  type ApprovalListQuery,
  type ApprovalListResponse,
  type ApprovalStatus,
  AUDIT_ACTIONS,
  type ProductionReleasePayload,
  productionReleasePayloadSchema,
  projectPlanPayloadSchema,
  qualityGatePayloadSchema,
  technicalPlanPayloadSchema,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { runControl } from '../../lib/control.ts';
import type { DeployContext } from '../../lib/deploy-context.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';

const approvalInclude = { decidedBy: { select: { id: true, name: true } } } as const;
type ApprovalRow = Prisma.ApprovalGetPayload<{ include: typeof approvalInclude }>;
type Db = PrismaClient | Prisma.TransactionClient;

async function toApprovals(db: Db, ctx: OrgContext, rows: ApprovalRow[]): Promise<Approval[]> {
  const projects = await db.project.findMany({
    where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((row) => row.projectId))] } },
    select: { id: true, name: true, status: true },
  });
  const byId = new Map(projects.map((project) => [project.id, project]));
  const taskSubjects = rows.filter((row) => row.subjectType === 'task').map((row) => row.subjectId);
  const tasks =
    taskSubjects.length === 0
      ? []
      : await db.task.findMany({ where: { organizationId: ctx.organizationId, id: { in: taskSubjects } }, select: { id: true, title: true } });
  const taskById = new Map(tasks.map((task) => [task.id, task]));
  // Phase 6: manual production deploys have a deployment subject.
  const deploymentSubjects = rows.filter((row) => row.subjectType === 'deployment').map((row) => row.subjectId);
  const deployments =
    deploymentSubjects.length === 0
      ? []
      : await db.deployment.findMany({ where: { organizationId: ctx.organizationId, id: { in: deploymentSubjects } }, select: { id: true, environmentId: true, environment: { select: { name: true } } } });
  const deploymentById = new Map(deployments.map((d) => [d.id, { id: d.id, environmentId: d.environmentId, environmentName: d.environment.name }]));
  const productionPayloads = new Map(rows.filter((row) => row.kind === 'production_release').map((row) => [row.id, productionReleasePayloadSchema.parse(row.payload)]));
  // Whether this caller may decide each pending production release (role and separation of duties, A-12): one batch
  // for the page (F2), so the query count does not grow with the number of pending approvals.
  const pendingProduction = rows.filter((row) => row.status === 'pending' && productionPayloads.has(row.id));
  const decided = await productionDecisionBlocks(db as Prisma.TransactionClient, {
    organizationId: ctx.organizationId,
    userId: ctx.userId,
    role: ctx.role,
    payloads: pendingProduction.map((row) => productionPayloads.get(row.id) as ProductionReleasePayload),
  });
  const blocks = new Map(pendingProduction.map((row, i) => [row.id, decided[i] ?? null]));
  // Quality gates (Phase 5): the current status of each listed defect, for the decided view.
  const gatePayloads = new Map(rows.filter((row) => row.kind === 'quality_gate').map((row) => [row.id, qualityGatePayloadSchema.parse(row.payload)]));
  const listed = [
    ...[...gatePayloads.values()].flatMap((payload) => payload.blockingDefects.map((d) => d.defectId)),
    ...[...productionPayloads.values()].flatMap((payload: ProductionReleasePayload) => payload.defectsInScope.map((d) => d.defectId)),
  ];
  const defects =
    listed.length === 0 ? [] : await db.defect.findMany({ where: { organizationId: ctx.organizationId, id: { in: listed } }, select: { id: true, status: true } });
  const defectStatus = new Map(defects.map((d) => [d.id, d.status]));
  return rows.map((row): Approval => {
    const project = byId.get(row.projectId);
    if (!project) throw new Error(`Approval ${row.id} has no project in its organization`);
    // The payload is a snapshot written by the orchestrator; parse it by kind so a malformed row can never leak extra keys.
    const base = {
      id: row.id,
      subjectType: row.subjectType,
      subjectId: row.subjectId,
      projectId: row.projectId,
      project,
      task: row.subjectType === 'task' ? (taskById.get(row.subjectId) ?? null) : null,
      deployment: row.subjectType === 'deployment' ? (deploymentById.get(row.subjectId) ?? null) : null,
      status: row.status,
      createdAt: row.createdAt.toISOString(),
      decidedBy: row.decidedBy,
      decidedAt: row.decidedAt?.toISOString() ?? null,
      // S5-9: decision reasons are hidden from viewers (every kind), as in the audit log (decisionReason).
      reason: ctx.role === 'VIEWER' ? null : row.reason,
    };
    if (row.kind === 'quality_gate') {
      const payload = gatePayloads.get(row.id) ?? qualityGatePayloadSchema.parse(row.payload);
      return {
        ...base,
        kind: 'quality_gate',
        payload,
        currentDefectStatuses: payload.blockingDefects.flatMap((d) => {
          const status = defectStatus.get(d.defectId);
          return status ? [{ defectId: d.defectId, status }] : [];
        }),
      };
    }
    if (row.kind === 'production_release') {
      const payload = productionPayloads.get(row.id) ?? productionReleasePayloadSchema.parse(row.payload);
      return {
        ...base,
        kind: 'production_release',
        payload,
        currentDefectStatuses: payload.defectsInScope.flatMap((d) => {
          const status = defectStatus.get(d.defectId);
          return status ? [{ defectId: d.defectId, status }] : [];
        }),
        decisionBlockedReason: blocks.get(row.id) ?? null,
      };
    }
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
 * Approve or reject an approval (REQ-15; Phase 5 REQ-47, REQ-62) through the orchestration control, audited when it
 * changed. A `quality_gate` approve needs a reason (400 VALIDATION_FAILED without one); a reason given for another kind
 * is stored (A-24). The reason is recorded in the audit metadata as `decisionReason`, which the viewer allowlist
 * excludes.
 */
export async function decide(
  prisma: PrismaClient,
  ctx: OrgContext,
  approvalId: string,
  decision: { decision: 'approve'; reason?: string } | { decision: 'reject'; reason: string },
  ip: string | null,
  deploy: DeployContext,
): Promise<Approval> {
  return prisma.$transaction(async (tx) => {
    const ref = await tx.approval.findFirst({ where: { id: approvalId, organizationId: ctx.organizationId }, select: { kind: true, status: true } });
    if (!ref) throw notFound('Approval');
    if (decision.decision === 'approve' && ref.kind === 'quality_gate' && ref.status === 'pending' && !decision.reason) {
      throw badRequest('Give a reason for accepting the remaining blocking defects.', { fieldErrors: { reason: ['Required'] } });
    }
    const result = await runControl(() =>
      decideApproval(tx, {
        organizationId: ctx.organizationId,
        approvalId,
        userId: ctx.userId,
        decision: decision.decision,
        reason: decision.reason,
        // Phase 6 (REQ-67): production releases check the approver role and separation of duties under the locks.
        role: ctx.role,
        deployQueue: deploy.deployQueue,
        maxRunningEnvironments: deploy.maxRunningEnvironments,
        maxEnvironmentsPerOrganization: deploy.maxEnvironmentsPerOrganization,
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
        metadata: { projectId: result.projectId, projectName: project.name, kind: result.kind, ...(decision.reason ? { decisionReason: decision.reason } : {}) },
        ip,
      });
    }
    const row = await tx.approval.findUniqueOrThrow({ where: { id: approvalId }, include: approvalInclude });
    const [approval] = await toApprovals(tx, ctx, [row]);
    if (!approval) throw new Error('Approval vanished inside its transaction');
    return approval;
  });
}
