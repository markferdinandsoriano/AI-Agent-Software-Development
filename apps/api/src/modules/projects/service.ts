import type { Prisma, PrismaClient } from '@aico/database';
import {
  AUDIT_ACTIONS,
  MAX_ACTIVE_PROJECTS_PER_ORGANIZATION,
  ORCHESTRATION_QUEUE,
  type CreateProjectBody,
  type PaginationQuery,
  type ProjectDetail,
  type ProjectSummary,
  ROLE_OUTPUT_SCHEMA_IDS,
  TASK_MAX_ATTEMPTS,
  taskIdempotencyKey,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { AppError, notFound } from '../../lib/errors.ts';
import { lockOrganization } from '../../lib/locks.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import {
  EMPTY_USAGE,
  formatUsd,
  projectInclude,
  type RunUsage,
  runInclude,
  taskInclude,
  toProjectDetail,
  toProjectSummary,
  ZERO_USD,
} from './mappers.ts';


const noCeoAgent = () =>
  new AppError(409, 'NO_CEO_AGENT', 'Register an enabled CEO agent before creating a project.');

async function loadDetail(db: Prisma.TransactionClient, ctx: OrgContext, id: string): Promise<ProjectDetail> {
  const project = await db.project.findFirst({ where: { id, organizationId: ctx.organizationId }, include: projectInclude });
  if (!project) throw notFound('Project');
  const where = { projectId: id, organizationId: ctx.organizationId };
  const [tasks, runs, usage] = await Promise.all([
    db.task.findMany({ where, include: taskInclude, orderBy: { id: 'asc' } }),
    db.agentRun.findMany({ where, include: runInclude, orderBy: { id: 'asc' } }),
    db.costRecord.groupBy({
      by: ['runId'],
      where,
      _sum: { inputTokens: true, outputTokens: true, cacheReadTokens: true, cacheWriteTokens: true, costUsd: true },
    }),
  ]);
  const usageByRun = new Map<string, RunUsage>(
    usage.map((row) => [
      row.runId,
      {
        inputTokens: row._sum.inputTokens ?? 0,
        outputTokens: row._sum.outputTokens ?? 0,
        cacheReadTokens: row._sum.cacheReadTokens ?? 0,
        cacheWriteTokens: row._sum.cacheWriteTokens ?? 0,
        costUsd: row._sum.costUsd ?? EMPTY_USAGE.costUsd,
      },
    ]),
  );
  return toProjectDetail(project, tasks, runs, usageByRun);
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
          _sum: { costUsd: true },
        });
  const costByProject = new Map(costs.map((row) => [row.projectId, formatUsd(row._sum.costUsd)]));
  return {
    items: page.items.map((row) => toProjectSummary(row, costByProject.get(row.id) ?? ZERO_USD)),
    nextCursor: page.nextCursor,
  };
}

/**
 * Creates the project, its root task for the CEO and the job that runs it, in one transaction with the audit row.
 * The worker picks the job up; from here on only the orchestrator changes task status.
 */
export async function createProject(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateProjectBody,
  ip: string | null,
): Promise<ProjectDetail> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const ceo = await tx.agent.findFirst({
      where: { organizationId: ctx.organizationId, role: 'CEO', enabled: true, archivedAt: null, suspendedAt: null },
      select: { id: true },
      orderBy: { id: 'asc' },
    });
    if (!ceo) throw noCeoAgent();
    // Serialized by the organization lock above, so concurrent requests cannot both pass the check.
    const active = await tx.project.count({ where: { organizationId: ctx.organizationId, status: 'active' } });
    if (active >= MAX_ACTIVE_PROJECTS_PER_ORGANIZATION) {
      throw new AppError(
        409,
        'TOO_MANY_ACTIVE_PROJECTS',
        `This organization already has ${MAX_ACTIVE_PROJECTS_PER_ORGANIZATION} active projects. Wait for one to finish before starting another.`,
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
    return loadDetail(tx, ctx, project.id);
  });
}
