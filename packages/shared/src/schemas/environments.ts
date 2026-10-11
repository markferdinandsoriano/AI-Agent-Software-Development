import { z } from 'zod';
import {
  DEPLOYMENT_ACTIONS,
  DEPLOYMENT_FAILURE_DETAILS,
  DEPLOYMENT_PHASES,
  DEPLOYMENT_STATUSES,
  DEPLOYMENT_TRIGGERS,
  ENVIRONMENT_DESIRED_STATES,
  ENVIRONMENT_HEALTH,
  ENVIRONMENT_NAMES,
  ENVIRONMENT_STATUSES,
  PROJECT_STATUSES,
  RELEASE_STATUSES,
} from '../orchestration.ts';
import { ENVIRONMENT_URL_PATTERN } from '../release.ts';
import { decisionReasonSchema } from './approvals.ts';
import { isoDateTimeSchema, paginationQuerySchema } from './common.ts';

/**
 * Phase 6 environments and deployments (ADR 0015). Every project has at most a `staging` and a `production`
 * environment on this host, reachable only on `http://<project hex>-<name>.localhost:<port>` (its edge on 127.0.0.1, S6-2).
 * The API reads their state from the database;
 * only the worker runs Podman. Deployment reasons are hidden from Viewers (null).
 */

/** A release as referenced from an environment or a deployment. */
export const environmentReleaseRefSchema = z.object({
  id: z.uuid(),
  version: z.string(),
  candidate: z.number().int().positive(),
  /** `v<version>-rc.<n>`. */
  tag: z.string(),
  status: z.enum(RELEASE_STATUSES),
  /** True when its image was removed from the image store (retention): it can no longer be deployed or rolled back to. */
  imageRemoved: z.boolean(),
});
export type EnvironmentReleaseRef = z.infer<typeof environmentReleaseRefSchema>;

export const deploymentSchema = z.object({
  id: z.uuid(),
  projectId: z.uuid(),
  environmentId: z.uuid(),
  environmentName: z.enum(ENVIRONMENT_NAMES),
  /** The release deployed (null for `stop`). */
  release: environmentReleaseRefSchema.nullable(),
  /** The release the environment served when the operation started. */
  fromRelease: environmentReleaseRefSchema.nullable(),
  action: z.enum(DEPLOYMENT_ACTIONS),
  trigger: z.enum(DEPLOYMENT_TRIGGERS),
  status: z.enum(DEPLOYMENT_STATUSES),
  phase: z.enum(DEPLOYMENT_PHASES).nullable(),
  /** The member who asked (manual); null for pipeline and reconcile operations. */
  requestedBy: z.object({ id: z.uuid(), name: z.string() }).nullable(),
  /** `awaiting_approval` (and decided) manual production deploys: the `production_release` approval. */
  approvalId: z.uuid().nullable(),
  /** The request's reason; null for a VIEWER (like decision reasons). */
  reason: z.string().nullable(),
  failureDetail: z.enum(DEPLOYMENT_FAILURE_DETAILS).nullable(),
  /** `waiting` deployments: the next window start (UTC), or null while a freeze holds it. */
  notBefore: isoDateTimeSchema.nullable(),
  /** True when a capped startup and probe log is stored (GET /deployments/:id/log). */
  hasLog: z.boolean(),
  logSizeBytes: z.number().int().nonnegative().nullable(),
  durationMs: z.number().int().nonnegative().nullable(),
  startedAt: isoDateTimeSchema.nullable(),
  finishedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type Deployment = z.infer<typeof deploymentSchema>;

export const environmentSummarySchema = z.object({
  id: z.uuid(),
  project: z.object({ id: z.uuid(), name: z.string(), status: z.enum(PROJECT_STATUSES) }),
  name: z.enum(ENVIRONMENT_NAMES),
  status: z.enum(ENVIRONMENT_STATUSES),
  health: z.enum(ENVIRONMENT_HEALTH),
  healthCheckedAt: isoDateTimeSchema.nullable(),
  desiredState: z.enum(ENVIRONMENT_DESIRED_STATES),
  /** Null until the worker allocates it at the first deployment. */
  port: z.number().int().min(1024).max(32767).nullable(),
  /**
   * `http://<project id hex>-<staging|production>.localhost:<port>` (environmentUrl, S6-2): the environment's own origin,
   * the only Host its edge serves; null without a port.
   */
  url: z.string().regex(ENVIRONMENT_URL_PATTERN).nullable(),
  currentRelease: environmentReleaseRefSchema.nullable(),
  previousRelease: environmentReleaseRefSchema.nullable(),
  lastDeployment: z
    .object({
      id: z.uuid(),
      action: z.enum(DEPLOYMENT_ACTIONS),
      trigger: z.enum(DEPLOYMENT_TRIGGERS),
      status: z.enum(DEPLOYMENT_STATUSES),
      createdAt: isoDateTimeSchema,
      finishedAt: isoDateTimeSchema.nullable(),
    })
    .nullable(),
  /** A request that has not finished (awaiting approval, waiting, queued or running), if any. */
  activeDeployment: z
    .object({ id: z.uuid(), action: z.enum(DEPLOYMENT_ACTIONS), status: z.enum(DEPLOYMENT_STATUSES), notBefore: isoDateTimeSchema.nullable(), approvalId: z.uuid().nullable() })
    .nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type EnvironmentSummary = z.infer<typeof environmentSummarySchema>;

/** GET /environments: every project's environments (portfolio), or one project's. Foreign `projectId` → empty. */
export const environmentListQuerySchema = z.object({ projectId: z.uuid().optional() });
export type EnvironmentListQuery = z.infer<typeof environmentListQuerySchema>;

export const environmentListResponseSchema = z.object({
  items: z.array(environmentSummarySchema),
  /**
   * S6-10: `available` when another environment may start now (the host has a slot under WORKER_MAX_RUNNING_ENVIRONMENTS
   * and this organization is under WORKER_MAX_ENVIRONMENTS_PER_ORG); the organization's environments desired running
   * and its quota. Host-wide counts (other organizations' environments) are not exposed.
   */
  capacity: z.strictObject({ available: z.boolean(), organizationRunning: z.number().int().nonnegative(), organizationMax: z.number().int().positive() }),
  /** The organization's production freeze (release policy, read live). */
  freeze: z.object({ active: z.boolean(), reason: z.string().nullable() }),
  /** When a production deploy could start now under the policy's windows: now (inside a window or none) or the next start. */
  nextWindowStart: isoDateTimeSchema,
});
export type EnvironmentListResponse = z.infer<typeof environmentListResponseSchema>;

/** GET /environments/:id: deployment history newest first, 50 per page by default (at most 100). */
export const environmentDetailQuerySchema = paginationQuerySchema.extend({ limit: paginationQuerySchema.shape.limit.unwrap().default(50) });
export type EnvironmentDetailQuery = z.infer<typeof environmentDetailQuerySchema>;

export const environmentDetailSchema = environmentSummarySchema.extend({
  deployments: z.array(deploymentSchema),
  nextCursor: z.uuid().nullable(),
  /** The release policy's approver role for production deploys and decisions. */
  approverRole: z.enum(['ADMIN', 'OWNER']),
  freeze: z.object({ active: z.boolean(), reason: z.string().nullable() }),
  nextWindowStart: isoDateTimeSchema,
});
export type EnvironmentDetail = z.infer<typeof environmentDetailSchema>;

/**
 * POST /environments/:id/deployments and POST /projects/:id/environments/:name/deployments (ADMIN; production `deploy`
 * needs the policy's approver role). `releaseId` is required for `deploy` and refused for the other actions; `reason`
 * (1–1000) is required for production and optional for staging (checked by the API against the environment).
 */
export const requestDeploymentBodySchema = z
  .strictObject({
    action: z.enum(DEPLOYMENT_ACTIONS),
    releaseId: z.uuid().optional(),
    reason: decisionReasonSchema.optional(),
  })
  .superRefine((value, ctx) => {
    if (value.action === 'deploy' && value.releaseId === undefined) ctx.addIssue({ code: 'custom', path: ['releaseId'], message: 'Required' });
    if (value.action !== 'deploy' && value.releaseId !== undefined) ctx.addIssue({ code: 'custom', path: ['releaseId'], message: 'Only a deploy names a release' });
  });
export type RequestDeploymentBody = z.infer<typeof requestDeploymentBodySchema>;

export const projectEnvironmentParamsSchema = z.object({ id: z.uuid(), name: z.enum(ENVIRONMENT_NAMES) });

/** GET /deployments/:id/log: `text/plain; charset=utf-8`, attachment with this server-built name. */
export function deploymentLogFilename(input: { environmentName: string; action: string; deploymentId: string }): string {
  return `deployment-${input.environmentName}-${input.action}-${input.deploymentId.slice(0, 8)}.log`;
}
