import type { Prisma, PrismaClient } from '@aico/database';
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
  type DeploymentTrigger,
  nextWindowStart,
} from '@aico/shared';
import { notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { deploymentInclude, releaseRefSelect, toDeployment, toReleaseRef } from '../deployments/mappers.ts';

/**
 * Phase 6 environments (REQ-105): the database's view (the worker alone runs Podman). Organization-scoped; a foreign
 * `projectId` yields an empty list. The capacity is host-wide (A-36): it counts every organization's environments.
 */

const environmentInclude = {
  project: { select: { id: true, name: true, status: true } },
  currentRelease: { select: releaseRefSelect },
  previousRelease: { select: releaseRefSelect },
} as const;
type EnvironmentRow = Prisma.EnvironmentGetPayload<{ include: typeof environmentInclude }>;

const ACTIVE = ['awaiting_approval', 'waiting', 'queued', 'running'] as const;

const factSelect = { id: true, environmentId: true, action: true, trigger: true, status: true, createdAt: true, finishedAt: true, notBefore: true, approvalId: true } as const;
type LastDeployment = Prisma.DeploymentGetPayload<{ select: typeof factSelect }>;

/** The newest deployment and the active one of each environment: two DISTINCT ON queries, whatever the number of environments. */
async function deploymentFacts(prisma: PrismaClient | Prisma.TransactionClient, environmentIds: string[]) {
  if (environmentIds.length === 0) return { last: new Map<string, LastDeployment>(), active: new Map<string, LastDeployment>() };
  const select = factSelect;
  const [last, active] = await Promise.all([
    prisma.deployment.findMany({ where: { environmentId: { in: environmentIds } }, orderBy: [{ environmentId: 'asc' }, { id: 'desc' }], distinct: ['environmentId'], select }),
    prisma.deployment.findMany({ where: { environmentId: { in: environmentIds }, status: { in: [...ACTIVE] } }, orderBy: [{ environmentId: 'asc' }, { id: 'desc' }], distinct: ['environmentId'], select }),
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
    url: row.port === null ? null : `http://127.0.0.1:${row.port}`,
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
export async function listEnvironments(prisma: PrismaClient, ctx: OrgContext, query: EnvironmentListQuery, maxRunningEnvironments: number): Promise<EnvironmentListResponse> {
  const [rows, running, policy] = await Promise.all([
    prisma.environment.findMany({
      where: { organizationId: ctx.organizationId, ...(query.projectId ? { projectId: query.projectId } : {}) },
      include: environmentInclude,
      orderBy: [{ projectId: 'desc' }, { name: 'asc' }],
      take: 200,
    }),
    prisma.environment.count({ where: { desiredState: 'running' } }),
    readReleasePolicyOf(prisma, ctx.organizationId),
  ]);
  const facts = await deploymentFacts(prisma, rows.map((r) => r.id));
  return {
    items: rows.map((row) => toSummary(row, facts)),
    capacity: { running, max: maxRunningEnvironments },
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
