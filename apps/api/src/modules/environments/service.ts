import { Prisma, type PrismaClient } from '@aico/database';
import { readReleasePolicyOf } from '@aico/orchestration/control';
import {
  type EnvironmentDetail,
  type EnvironmentDetailQuery,
  type EnvironmentHealth,
  type EnvironmentListQuery,
  type EnvironmentListResponse,
  type EnvironmentStatus,
  type EnvironmentSummary,
  type EnvironmentDesiredState,
  type DeploymentAction,
  type DeploymentStatus,
  type DeploymentTrigger,
  environmentUrl,
  nextWindowStart,
} from '@aico/shared';
import type { DeployContext } from '../../lib/deploy-context.ts';
import { notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { deploymentInclude, releaseRefSelect, toDeployment, toReleaseRef } from '../deployments/mappers.ts';

/**
 * Phase 6 environments (REQ-105): the database's view (the worker alone runs Podman). Organization-scoped; a foreign
 * `projectId` yields an empty list. The capacity says whether another environment may start (the host and the
 * organization both have room, S6-10) and shows only the organization's own count: other organizations' environments are
 * counted but never exposed.
 */

const environmentInclude = {
  project: { select: { id: true, name: true, status: true } },
  currentRelease: { select: releaseRefSelect },
  previousRelease: { select: releaseRefSelect },
} as const;
type EnvironmentRow = Prisma.EnvironmentGetPayload<{ include: typeof environmentInclude }>;

const ACTIVE = ['awaiting_approval', 'waiting', 'queued', 'running'] as const;

interface LastDeployment {
  id: string;
  environmentId: string;
  action: DeploymentAction;
  trigger: string;
  status: DeploymentStatus;
  createdAt: Date;
  finishedAt: Date | null;
  notBefore: Date | null;
  approvalId: string | null;
}

/**
 * The newest deployment and the active one of each environment (F7): two SQL `DISTINCT ON` queries, each reading one
 * row per environment from the (environmentId, id DESC) index. Prisma's `distinct` filters in memory after fetching
 * every row, so it would read the environments' whole deployment histories.
 */
async function deploymentFacts(prisma: PrismaClient | Prisma.TransactionClient, environmentIds: string[]) {
  if (environmentIds.length === 0) return { last: new Map<string, LastDeployment>(), active: new Map<string, LastDeployment>() };
  const ids = Prisma.sql`${environmentIds}::uuid[]`;
  const [last, active] = await Promise.all([
    prisma.$queryRaw<LastDeployment[]>`
      SELECT DISTINCT ON ("environmentId") id, "environmentId", action::text AS action, trigger, status::text AS status, "createdAt", "finishedAt", "notBefore", "approvalId"
      FROM "Deployment" WHERE "environmentId" = ANY(${ids}) ORDER BY "environmentId", id DESC`,
    prisma.$queryRaw<LastDeployment[]>`
      SELECT DISTINCT ON ("environmentId") id, "environmentId", action::text AS action, trigger, status::text AS status, "createdAt", "finishedAt", "notBefore", "approvalId"
      FROM "Deployment" WHERE "environmentId" = ANY(${ids}) AND status::text = ANY(${[...ACTIVE]}::text[]) ORDER BY "environmentId", id DESC`,
  ]);
  return { last: new Map(last.map((d) => [d.environmentId, d])), active: new Map(active.map((d) => [d.environmentId, d])) };
}

function toSummary(row: EnvironmentRow, facts: Awaited<ReturnType<typeof deploymentFacts>>): EnvironmentSummary {
  const last = facts.last.get(row.id);
  const active = facts.active.get(row.id);
  return {
    id: row.id,
    project: row.project,
    name: row.name,
    status: row.status as EnvironmentStatus,
    health: row.health as EnvironmentHealth,
    healthCheckedAt: row.healthCheckedAt?.toISOString() ?? null,
    desiredState: row.desiredState as EnvironmentDesiredState,
    port: row.port,
    // S6-2: the environment's own hostname; its edge refuses any other Host.
    url: row.port === null ? null : environmentUrl(row.projectId, row.name, row.port),
    currentRelease: toReleaseRef(row.currentRelease),
    previousRelease: toReleaseRef(row.previousRelease),
    lastDeployment: last
      ? { id: last.id, action: last.action, trigger: last.trigger as DeploymentTrigger, status: last.status, createdAt: last.createdAt.toISOString(), finishedAt: last.finishedAt?.toISOString() ?? null }
      : null,
    activeDeployment: active ? { id: active.id, action: active.action, status: active.status, notBefore: active.notBefore?.toISOString() ?? null, approvalId: active.approvalId } : null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** GET /environments (VIEWER): staging before production within each project, projects newest first. */
export async function listEnvironments(
  prisma: PrismaClient,
  ctx: OrgContext,
  query: EnvironmentListQuery,
  limits: Pick<DeployContext, 'maxRunningEnvironments' | 'maxEnvironmentsPerOrganization'>,
): Promise<EnvironmentListResponse> {
  const [rows, running, organizationRunning, policy] = await Promise.all([
    prisma.environment.findMany({
      where: { organizationId: ctx.organizationId, ...(query.projectId ? { projectId: query.projectId } : {}) },
      include: environmentInclude,
      orderBy: [{ projectId: 'desc' }, { name: 'asc' }],
      take: 200,
    }),
    prisma.environment.count({ where: { desiredState: 'running' } }),
    prisma.environment.count({ where: { organizationId: ctx.organizationId, desiredState: 'running' } }),
    readReleasePolicyOf(prisma, ctx.organizationId),
  ]);
  const facts = await deploymentFacts(prisma, rows.map((r) => r.id));
  return {
    items: rows.map((row) => toSummary(row, facts)),
    capacity: {
      available: running < limits.maxRunningEnvironments && organizationRunning < limits.maxEnvironmentsPerOrganization,
      organizationRunning,
      organizationMax: limits.maxEnvironmentsPerOrganization,
    },
    freeze: policy.freeze,
    nextWindowStart: nextWindowStart(policy.windows, new Date()).toISOString(),
  };
}

/** GET /environments/:id (VIEWER): the summary plus the deployment history, newest first. */
export async function getEnvironment(prisma: PrismaClient, ctx: OrgContext, id: string, query: EnvironmentDetailQuery): Promise<EnvironmentDetail> {
  const row = await prisma.environment.findFirst({ where: { id, organizationId: ctx.organizationId }, include: environmentInclude });
  if (!row) throw notFound('Environment');
  const [facts, deployments, policy] = await Promise.all([
    deploymentFacts(prisma, [row.id]),
    prisma.deployment.findMany({
      where: { environmentId: row.id, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
      include: deploymentInclude,
      orderBy: { id: 'desc' },
      take: query.limit + 1,
    }),
    readReleasePolicyOf(prisma, ctx.organizationId),
  ]);
  const page = toPage(deployments, query.limit);
  return {
    ...toSummary(row, facts),
    deployments: page.items.map((d) => toDeployment(d, ctx)),
    nextCursor: page.nextCursor,
    approverRole: policy.approverRole,
    freeze: policy.freeze,
    nextWindowStart: nextWindowStart(policy.windows, new Date()).toISOString(),
  };
}
