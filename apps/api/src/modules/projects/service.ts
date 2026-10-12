import type { Prisma, PrismaClient } from '@aico/database';
import { cancelProject, pauseProject, resumeProject } from '@aico/orchestration/control';
import {
  AUDIT_ACTIONS,
  type AuditAction,
  MAX_ACTIVE_PROJECTS_PER_ORGANIZATION,
  OPEN_PROJECT_STATUSES,
  ORCHESTRATION_QUEUE,
  type CreateProjectBody,
  type PaginationQuery,
  type PendingApproval,
  type ProjectDetail,
  projectPlanPayloadSchema,
  type ProjectSummary,
  CODING_ROLES,
  productionReleasePayloadSchema,
  qualityGatePayloadSchema,
  ROLE_OUTPUT_SCHEMA_IDS,
  type TaskOutputResponse,
  TASK_MAX_ATTEMPTS,
  taskIdempotencyKey,
  technicalPlanPayloadSchema,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { runControl } from '../../lib/control.ts';
import { AppError, notFound } from '../../lib/errors.ts';
import { lockOrganization } from '../../lib/locks.ts';
import { toPage } from '../../lib/pagination.ts';
import { readAll } from '../../lib/queries.ts';
import { loadExhaustion, taskWaitingFor } from '../../lib/usage-windows.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { isCodingOrReleaseTask, LINKABLE_PROJECT_STATUSES } from '../github/eligibility.ts';
import { latestTaskReleases } from '../releases/task-release.ts';
import { pendingApprovalKinds, taskPullRequests } from '../repositories/pull-requests.ts';
import { Prisma as PrismaNamespace } from '@aico/database';
import {
  EMPTY_USAGE,
  projectInclude,
  type RunUsage,
  runInclude,
  taskInclude,
  taskOmit,
  toProjectDetail,
  toProjectSummary,
  toRunUsage,
  USAGE_AGGREGATE,
} from './mappers.ts';


const noCeoAgent = () =>
  new AppError(409, 'NO_CEO_AGENT', 'Register an enabled CEO agent before creating a project.');

export async function loadDetail(db: Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<ProjectDetail> {
  const project = await db.project.findFirst({ where: { id, organizationId: ctx.organizationId }, include: projectInclude });
  if (!project) throw notFound('Project');
  const where = { projectId: id, organizationId: ctx.organizationId };
  // Run in order inside a transaction (one connection), concurrently otherwise.
  const [tasks, runs, usage, pendingApproval, repository, pullRequests, approvalKinds, nested, gateApprovals] = await readAll(db, [
    () => db.task.findMany({ where, include: taskInclude, omit: taskOmit, orderBy: { id: 'asc' } }),
    // Top-level runs (one per attempt, REQ-55); review runs are counted on their coding run.
    () => db.agentRun.findMany({ where: { ...where, parentRunId: null }, include: runInclude, orderBy: { id: 'asc' } }),
    () => db.costRecord.groupBy({ by: ['runId'], where, ...USAGE_AGGREGATE }),
    () => db.approval.findFirst({
      where: { organizationId: ctx.organizationId, projectId: id, status: 'pending' },
      select: { id: true, kind: true, payload: true, createdAt: true },
      orderBy: { id: 'asc' },
    }),
    () => db.repository.findFirst({ where: { organizationId: ctx.organizationId, projectId: id }, select: { id: true, name: true, provider: true, status: true, origin: true, targetBranch: true, githubOwner: true } }),
    () => db.task.findMany({ where: { ...where, assigneeRole: { in: [...CODING_ROLES] } }, select: { id: true } }).then((rows) =>
      taskPullRequests(db, ctx.organizationId, rows.map((row) => row.id)),
    ),
    () => pendingApprovalKinds(db, ctx.organizationId, [id]),
    () => db.agentRun.findMany({ where: { ...where, parentRunId: { not: null } }, select: { id: true, parentRunId: true } }),
    () => db.approval.findMany({ where: { organizationId: ctx.organizationId, projectId: id, kind: 'quality_gate' }, select: { id: true, subjectId: true }, orderBy: { id: 'asc' } }),
  ] as const);
  const usageByRun = new Map<string, RunUsage>(usage.map((row) => [row.runId, toRunUsage(row)]));
  const pending: PendingApproval | null = !pendingApproval
    ? null
    : pendingApproval.kind === 'technical_plan'
      ? { id: pendingApproval.id, kind: 'technical_plan', createdAt: pendingApproval.createdAt.toISOString(), payload: technicalPlanPayloadSchema.parse(pendingApproval.payload) }
      : pendingApproval.kind === 'quality_gate'
        ? { id: pendingApproval.id, kind: 'quality_gate', createdAt: pendingApproval.createdAt.toISOString(), payload: qualityGatePayloadSchema.parse(pendingApproval.payload) }
        : pendingApproval.kind === 'production_release'
          ? { id: pendingApproval.id, kind: 'production_release', createdAt: pendingApproval.createdAt.toISOString(), payload: productionReleasePayloadSchema.parse(pendingApproval.payload) }
          : { id: pendingApproval.id, kind: 'project_plan', createdAt: pendingApproval.createdAt.toISOString(), payload: projectPlanPayloadSchema.parse(pendingApproval.payload) };
  const byId = new Map(tasks.map((task) => [task.id, task]));
  const parentRoles = new Map(
    tasks.flatMap((task) => {
      const parent = task.parentTaskId ? byId.get(task.parentTaskId) : undefined;
      return parent ? [[task.id, parent.assigneeRole] as const] : [];
    }),
  );
  const reviewsByRun = new Map<string, { count: number; costUsd: PrismaNamespace.Decimal }>();
  for (const review of nested) {
    if (!review.parentRunId) continue;
    const entry = reviewsByRun.get(review.parentRunId) ?? { count: 0, costUsd: new PrismaNamespace.Decimal(0) };
    entry.count += 1;
    entry.costUsd = entry.costUsd.plus(usageByRun.get(review.id)?.costUsd ?? 0);
    reviewsByRun.set(review.parentRunId, entry);
  }
  const qualityGateApprovals = new Map(gateApprovals.map((a) => [a.subjectId, a.id]));
  // Phase 7 (REQ-51, REQ-53): one window query, only when a task could be waiting (queued, or a release waiting).
  const needsWindows = tasks.some((t) => t.status === 'queued');
  // A release task waiting for a usage window is queued too, so the same lookup serves its release.
  const exhaustion = needsWindows ? await loadExhaustion(db) : null;
  const releases = await latestTaskReleases(db, ctx.organizationId, tasks.filter((t) => t.kind === 'release').map((t) => t.id), exhaustion);
  const waiting = new Map(
    tasks.flatMap((t) => {
      const waitingFor = taskWaitingFor(t, t.assignee?.currentConfigVersion?.provider, exhaustion);
      return waitingFor ? [[t.id, waitingFor] as const] : [];
    }),
  );
  // ADR 0020 (REQ-39): linkable while open, without a repository and before any coding or release run (C-5).
  const codingStarted = runs.some((run) => {
    const task = byId.get(run.taskId);
    return task !== undefined && isCodingOrReleaseTask(task);
  });
  const linkable = LINKABLE_PROJECT_STATUSES.includes(project.status) && repository === null && !codingStarted;
  return toProjectDetail(project, tasks, runs, usageByRun, pending, { pullRequests, approvalKinds, parentRoles, qualityGateApprovals, reviewsByRun, releases, waiting }, repository, linkable);
}

export function getProject(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<ProjectDetail> {
  return loadDetail(prisma, ctx, id);
}

/** Newest first: UUIDv7 ids are time-ordered, so the cursor walks ids downwards. */
export async function listProjects(
  prisma: PrismaClient,
  ctx: OrgContext,
  query: PaginationQuery,
): Promise<{ items: ProjectSummary[]; nextCursor: string | null }> {
  const rows = await prisma.project.findMany({
    where: { organizationId: ctx.organizationId, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit);
  const costs =
    page.items.length === 0
      ? []
      : await prisma.costRecord.groupBy({
          by: ['projectId'],
          where: { organizationId: ctx.organizationId, projectId: { in: page.items.map((p) => p.id) } },
          ...USAGE_AGGREGATE,
        });
  const usageByProject = new Map(costs.map((row) => [row.projectId, toRunUsage(row)]));
  return {
    items: page.items.map((row) => toProjectSummary(row, usageByProject.get(row.id) ?? EMPTY_USAGE)),
    nextCursor: page.nextCursor,
  };
}

/**
 * Creates the project, its root task for the CEO and the job that runs it, with the `project.created` audit row, in the
 * caller's transaction (the organization lock serializes the CEO and open-project checks). Shared by POST /projects
 * and the board import (ADR 0019, REQ-27), which adds its own rows in the same transaction.
 * The worker picks the job up; from here on only the orchestrator changes task status.
 */
export async function createProjectInTx(
  tx: Prisma.TransactionClient,
  ctx: OrgContext,
  body: { name: string; brief: string },
  ip: string | null,
): Promise<{ projectId: string }> {
  await lockOrganization(tx, ctx.organizationId);
  const ceo = await tx.agent.findFirst({
    where: { organizationId: ctx.organizationId, role: 'CEO', enabled: true, archivedAt: null, suspendedAt: null },
    select: { id: true },
    orderBy: { id: 'asc' },
  });
  if (!ceo) throw noCeoAgent();
  // Serialized by the organization lock above, so concurrent requests cannot both pass the check.
  // Paused and cancelling projects count too (A-13): pausing must not get around the cap.
  const open = await tx.project.count({ where: { organizationId: ctx.organizationId, status: { in: [...OPEN_PROJECT_STATUSES] } } });
  if (open >= MAX_ACTIVE_PROJECTS_PER_ORGANIZATION) {
    throw new AppError(
      409,
      'TOO_MANY_ACTIVE_PROJECTS',
      `This organization already has ${MAX_ACTIVE_PROJECTS_PER_ORGANIZATION} open projects. Wait for one to finish (or cancel one) before starting another.`,
      { limit: MAX_ACTIVE_PROJECTS_PER_ORGANIZATION },
    );
  }
  const project = await tx.project.create({
    data: { organizationId: ctx.organizationId, name: body.name, brief: body.brief, createdById: ctx.userId },
  });
  const task = await tx.task.create({
    data: {
      organizationId: ctx.organizationId,
      projectId: project.id,
      title: body.name,
      objective: body.brief,
      acceptanceCriteria: [],
      assigneeRole: 'CEO',
      assigneeAgentId: ceo.id,
      status: 'queued',
      outputSchemaId: ROLE_OUTPUT_SCHEMA_IDS.CEO,
      maxAttempts: TASK_MAX_ATTEMPTS,
    },
  });
  await tx.job.create({
    data: {
      organizationId: ctx.organizationId,
      queue: ORCHESTRATION_QUEUE,
      kind: 'run_task',
      payload: { taskId: task.id },
      // Phase 6 (ADR 0017): the fair claim ranks jobs per project.
      projectId: project.id,
      idempotencyKey: taskIdempotencyKey(task.id),
      maxAttempts: TASK_MAX_ATTEMPTS,
    },
  });
  await recordAudit(tx, {
    organizationId: ctx.organizationId,
    actorUserId: ctx.userId,
    action: AUDIT_ACTIONS.PROJECT_CREATED,
    targetType: 'project',
    targetId: project.id,
    metadata: { name: project.name },
    ip,
  });
  return { projectId: project.id };
}

/** POST /projects: `createProjectInTx` and the detail, in one transaction. */
export async function createProject(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateProjectBody,
  ip: string | null,
): Promise<ProjectDetail> {
  return prisma.$transaction(async (tx) => {
    const { projectId } = await createProjectInTx(tx, ctx, body, ip);
    return loadDetail(tx, ctx, projectId);
  });
}

export type ProjectControl = 'pause' | 'resume' | 'cancel';

const CONTROL_AUDIT: Record<ProjectControl, AuditAction> = {
  pause: AUDIT_ACTIONS.PROJECT_PAUSED,
  resume: AUDIT_ACTIONS.PROJECT_RESUMED,
  cancel: AUDIT_ACTIONS.PROJECT_CANCELLED,
};

/**
 * Pause, resume or cancel (REQ-12): the orchestration control decides and writes the status, then the audit row is
 * written in the same transaction (status triggers notify on commit). An idempotent repeat writes nothing.
 */
export async function controlProject(
  prisma: PrismaClient,
  ctx: OrgContext,
  id: string,
  action: ProjectControl,
  ip: string | null,
): Promise<ProjectDetail> {
  return prisma.$transaction(async (tx) => {
    const input = { organizationId: ctx.organizationId, projectId: id, userId: ctx.userId };
    const result = await runControl(() =>
      action === 'pause' ? pauseProject(tx, input) : action === 'resume' ? resumeProject(tx, input) : cancelProject(tx, input),
    );
    const detail = await loadDetail(tx, ctx, id);
    if (result.changed) {
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: CONTROL_AUDIT[action],
        targetType: 'project',
        targetId: id,
        metadata: { name: detail.name, from: result.from, to: result.status },
        ip,
      });
    }
    return detail;
  });
}

/** The accepted output of one task of the project; 404 when the task has none (not succeeded, or another project). */
export async function getTaskOutput(prisma: PrismaClient, ctx: OrgContext, projectId: string, taskId: string): Promise<TaskOutputResponse> {
  const task = await prisma.task.findFirst({
    where: { id: taskId, projectId, organizationId: ctx.organizationId, status: 'succeeded' },
    select: { id: true, outputSchemaId: true, output: true },
  });
  if (!task || task.outputSchemaId === null || task.output === null) throw notFound('Task output');
  return { taskId: task.id, outputSchemaId: task.outputSchemaId as TaskOutputResponse['outputSchemaId'], output: task.output };
}
