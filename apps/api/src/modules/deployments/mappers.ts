import type { Prisma } from '@aico/database';
import type { Deployment, DeploymentFailureDetail, DeploymentPhase, DeploymentTrigger, EnvironmentReleaseRef } from '@aico/shared';
import type { OrgContext } from '../../plugins/auth.ts';

/** Phase 6: shared selects and mappers of environments and deployments (reasons hidden from Viewers). */

export const releaseRefSelect = { id: true, version: true, candidate: true, tag: true, status: true, imageRemovedAt: true } as const;
type ReleaseRefRow = Prisma.ReleaseGetPayload<{ select: typeof releaseRefSelect }>;

export function toReleaseRef(row: ReleaseRefRow | null): EnvironmentReleaseRef | null {
  if (!row) return null;
  return { id: row.id, version: row.version, candidate: row.candidate, tag: row.tag, status: row.status, imageRemoved: row.imageRemovedAt !== null };
}

export const deploymentInclude = {
  environment: { select: { name: true } },
  release: { select: releaseRefSelect },
  fromRelease: { select: releaseRefSelect },
  requestedBy: { select: { id: true, name: true } },
} as const;
export type DeploymentRow = Prisma.DeploymentGetPayload<{ include: typeof deploymentInclude }>;

export function toDeployment(row: DeploymentRow, ctx: Pick<OrgContext, 'role'>): Deployment {
  return {
    id: row.id,
    projectId: row.projectId,
    environmentId: row.environmentId,
    environmentName: row.environment.name,
    release: toReleaseRef(row.release),
    fromRelease: toReleaseRef(row.fromRelease),
    action: row.action,
    trigger: row.trigger as DeploymentTrigger,
    status: row.status,
    phase: row.phase as DeploymentPhase | null,
    requestedBy: row.requestedBy,
    approvalId: row.approvalId,
    reason: ctx.role === 'VIEWER' ? null : row.reason,
    failureDetail: row.failureDetail as DeploymentFailureDetail | null,
    notBefore: row.notBefore?.toISOString() ?? null,
    hasLog: row.logKey !== null,
    logSizeBytes: row.logSizeBytes,
    durationMs: row.durationMs,
    startedAt: row.startedAt?.toISOString() ?? null,
    finishedAt: row.finishedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}
