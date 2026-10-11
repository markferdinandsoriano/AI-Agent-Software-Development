import { type ArtifactReader, ArtifactStoreError } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import { cancelDeployment, type RequestDeploymentInput, requestDeployment } from '@aico/orchestration/control';
import { AUDIT_ACTIONS, type Deployment, deploymentLogFilename, type EnvironmentName, type RequestDeploymentBody } from '@aico/shared';
import type { FastifyBaseLogger } from 'fastify';
import { recordAudit } from '../../lib/audit.ts';
import { runControl } from '../../lib/control.ts';
import { AppError, notFound } from '../../lib/errors.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { deploymentInclude, toDeployment } from './mappers.ts';

/** Where deploy jobs go and the host's capacity (WORKER_DEPLOY_QUEUE, WORKER_MAX_RUNNING_ENVIRONMENTS; must match the worker). */
export interface DeployContext {
  deployQueue: string;
  maxRunningEnvironments: number;
}

/** GET /deployments/:id (VIEWER): reasons are null for Viewers. */
export async function getDeployment(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<Deployment> {
  const row = await prisma.deployment.findFirst({ where: { id, organizationId: ctx.organizationId }, include: deploymentInclude });
  if (!row) throw notFound('Deployment');
  return toDeployment(row, ctx);
}

/** GET /deployments/:id/log (VIEWER): the sha256-verified capped log, or 500 ARTIFACT_UNAVAILABLE. */
export async function getDeploymentLog(prisma: PrismaClient, store: ArtifactReader, log: FastifyBaseLogger, ctx: OrgContext, id: string): Promise<{ bytes: Buffer; filename: string }> {
  const row = await prisma.deployment.findFirst({
    where: { id, organizationId: ctx.organizationId },
    select: { id: true, action: true, logKey: true, logSha256: true, logSizeBytes: true, environment: { select: { name: true } } },
  });
  if (!row) throw notFound('Deployment');
  if (!row.logKey || !row.logSha256 || row.logSizeBytes === null) throw notFound('Deployment log');
  try {
    const bytes = await store.get(row.logKey, row.logSha256, { expectedSize: row.logSizeBytes });
    return { bytes, filename: deploymentLogFilename({ environmentName: row.environment.name, action: row.action, deploymentId: row.id }) };
  } catch (error) {
    log.error({ deploymentId: row.id, organizationId: ctx.organizationId, code: error instanceof ArtifactStoreError ? error.code : 'unknown' }, 'Deployment log unavailable');
    throw new AppError(500, 'ARTIFACT_UNAVAILABLE', 'This log cannot be shown: its stored content is missing or failed its integrity check.');
  }
}

/**
 * POST /environments/:id/deployments and POST /projects/:id/environments/:name/deployments (REQ-72, REQ-77): one
 * transaction through the control (organization → project → environment locks), audited `deployment.requested` with
 * the reason as `decisionReason` (hidden from Viewers).
 */
export async function createDeployment(
  prisma: PrismaClient,
  ctx: OrgContext,
  target: { environmentId: string } | { projectId: string; name: EnvironmentName },
  body: RequestDeploymentBody,
  ip: string | null,
  deploy: DeployContext,
): Promise<Deployment> {
  return prisma.$transaction(async (tx) => {
    if ('projectId' in target) {
      const project = await tx.project.findFirst({ where: { id: target.projectId, organizationId: ctx.organizationId }, select: { id: true } });
      if (!project) throw notFound('Project');
    }
    const user = await tx.user.findUniqueOrThrow({ where: { id: ctx.userId }, select: { name: true } });
    const input: RequestDeploymentInput = {
      organizationId: ctx.organizationId,
      userId: ctx.userId,
      userName: user.name,
      role: ctx.role,
      target,
      action: body.action,
      ...(body.releaseId ? { releaseId: body.releaseId } : {}),
      ...(body.reason ? { reason: body.reason } : {}),
      maxRunningEnvironments: deploy.maxRunningEnvironments,
      deployQueue: deploy.deployQueue,
    };
    const result = await runControl(() => requestDeployment(tx, input));
    const row = await tx.deployment.findUniqueOrThrow({ where: { id: result.deploymentId }, include: deploymentInclude });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.DEPLOYMENT_REQUESTED,
      targetType: 'deployment',
      targetId: result.deploymentId,
      metadata: {
        projectId: result.projectId,
        projectName: result.projectName,
        action: body.action,
        environment: result.environmentName,
        environmentId: result.environmentId,
        releaseId: row.releaseId,
        trigger: 'manual',
        status: result.status,
        ...(result.approvalId ? { approvalId: result.approvalId } : {}),
        ...(body.reason ? { decisionReason: body.reason } : {}),
      },
      ip,
    });
    return toDeployment(row, ctx);
  });
}

/** POST /deployments/:id/cancel (ADMIN, REQ-78): only a request that has not started; repeating is a no-op. */
export async function cancelDeploymentRequest(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<Deployment> {
  return prisma.$transaction(async (tx) => {
    const result = await runControl(() => cancelDeployment(tx, { organizationId: ctx.organizationId, deploymentId: id }));
    const row = await tx.deployment.findUniqueOrThrow({ where: { id }, include: deploymentInclude });
    if (result.changed) {
      const project = await tx.project.findUniqueOrThrow({ where: { id: result.projectId }, select: { name: true } });
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.DEPLOYMENT_CANCELLED,
        targetType: 'deployment',
        targetId: id,
        metadata: { projectId: result.projectId, projectName: project.name, action: result.action, environment: row.environment.name, environmentId: result.environmentId },
        ip,
      });
    }
    return toDeployment(row, ctx);
  });
}
