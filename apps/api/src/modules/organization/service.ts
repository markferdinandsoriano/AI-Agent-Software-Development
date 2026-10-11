import type { Prisma, PrismaClient } from '@aico/database';
import { onReleasePolicyChanged } from '@aico/orchestration/control';
import {
  AUDIT_ACTIONS,
  DEFAULT_MAX_CONCURRENT_RUNS_PER_PROJECT,
  DEFAULT_QUALITY_POLICY,
  DEFAULT_RELEASE_POLICY,
  type OrganizationSettings,
  qualityPolicySchema,
  type QualityPolicyDto,
  releasePolicySchema,
  type ReleasePolicyDto,
  type UpdateOrganizationSettingsBody,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { AppError } from '../../lib/errors.ts';
import { lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';

const settingsSelect = { dailyCostLimitUsd: true, requirePlanApproval: true, qualityPolicy: true, releasePolicy: true, maxConcurrentRunsPerProject: true, maxConcurrentRuns: true } as const;

/** The stored policy (Zod-validated; a malformed row reads as the default rather than leaking keys). */
function toPolicy(value: Prisma.JsonValue): QualityPolicyDto {
  const parsed = qualityPolicySchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_QUALITY_POLICY;
}

/** Phase 6: the stored release policy (a malformed row reads as the default). */
function toReleasePolicy(value: Prisma.JsonValue): ReleasePolicyDto {
  const parsed = releasePolicySchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_RELEASE_POLICY;
}

function toSettings(row: {
  dailyCostLimitUsd: { toFixed(digits: number): string } | null;
  requirePlanApproval: boolean;
  qualityPolicy: Prisma.JsonValue;
  releasePolicy: Prisma.JsonValue;
  maxConcurrentRunsPerProject: number;
  maxConcurrentRuns: number | null;
}): OrganizationSettings {
  return {
    dailyCostLimitUsd: row.dailyCostLimitUsd?.toFixed(2) ?? null,
    requirePlanApproval: row.requirePlanApproval,
    qualityPolicy: toPolicy(row.qualityPolicy),
    releasePolicy: toReleasePolicy(row.releasePolicy),
    maxConcurrentRunsPerProject: row.maxConcurrentRunsPerProject ?? DEFAULT_MAX_CONCURRENT_RUNS_PER_PROJECT,
    maxConcurrentRuns: row.maxConcurrentRuns,
  };
}

const samePolicy = (a: QualityPolicyDto, b: QualityPolicyDto) => (Object.keys(a) as (keyof QualityPolicyDto)[]).every((key) => a[key] === b[key]);

/** Deep comparison of JSON values (key order does not matter). */
function sameJson(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (typeof a !== 'object' || typeof b !== 'object' || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((value, i) => sameJson(value, b[i]));
  const ka = Object.keys(a);
  const kb = Object.keys(b);
  return ka.length === kb.length && ka.every((key) => sameJson((a as Record<string, unknown>)[key], (b as Record<string, unknown>)[key]));
}

export async function getSettings(prisma: PrismaClient, ctx: OrgContext): Promise<OrganizationSettings> {
  return toSettings(await prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: settingsSelect }));
}

/**
 * PATCH /organization/settings (OWNER, REQ-19). Takes effect for the next claim and the next plan; existing
 * approvals are unaffected and lowering the limit pauses nothing by itself (A-18). Phase 5 (REQ-8): the quality policy
 * is replaced whole (A-23), under the organization lock, audited `organization.quality_policy_updated` with `from` and
 * `to` only when it changed; it applies to runs that start later (each run snapshots it).
 */
export async function updateSettings(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: UpdateOrganizationSettingsBody,
  ip: string | null,
): Promise<OrganizationSettings> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const before = toSettings(await tx.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: settingsSelect }));
    // REQ-14: separation of duties needs two members at the approver role or above (OWNER counts for ADMIN).
    const next = body.releasePolicy;
    if (next?.separationOfDuties && (!before.releasePolicy.separationOfDuties || before.releasePolicy.approverRole !== next.approverRole)) {
      const approvers = await tx.membership.count({ where: { organizationId: ctx.organizationId, role: { in: next.approverRole === 'OWNER' ? ['OWNER'] : ['OWNER', 'ADMIN'] } } });
      if (approvers < 2) {
        throw new AppError(409, 'NOT_ENOUGH_APPROVERS', `Separation of duties needs at least two members who can approve production releases (${next.approverRole === 'OWNER' ? 'owners' : 'owners or admins'}).`, {
          reason: 'not_enough_approvers',
          approverRole: next.approverRole,
          approvers,
        });
      }
    }
    const after = toSettings(
      await tx.organization.update({
        where: { id: ctx.organizationId },
        data: {
          ...(body.dailyCostLimitUsd !== undefined ? { dailyCostLimitUsd: body.dailyCostLimitUsd } : {}),
          ...(body.requirePlanApproval !== undefined ? { requirePlanApproval: body.requirePlanApproval } : {}),
          ...(body.qualityPolicy !== undefined ? { qualityPolicy: body.qualityPolicy } : {}),
          ...(body.releasePolicy !== undefined ? { releasePolicy: body.releasePolicy } : {}),
          ...(body.maxConcurrentRunsPerProject !== undefined ? { maxConcurrentRunsPerProject: body.maxConcurrentRunsPerProject } : {}),
          ...(body.maxConcurrentRuns !== undefined ? { maxConcurrentRuns: body.maxConcurrentRuns } : {}),
        },
        select: settingsSelect,
      }),
    );
    if (!samePolicy(before.qualityPolicy, after.qualityPolicy)) {
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.ORGANIZATION_QUALITY_POLICY_UPDATED,
        targetType: 'organization',
        targetId: ctx.organizationId,
        metadata: { from: before.qualityPolicy, to: after.qualityPolicy },
        ip,
      });
    }
    if (!sameJson(before.releasePolicy, after.releasePolicy)) {
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.ORGANIZATION_RELEASE_POLICY_UPDATED,
        targetType: 'organization',
        targetId: ctx.organizationId,
        metadata: { from: before.releasePolicy, to: after.releasePolicy },
        ip,
      });
      // REQ-14 (A-11): a freeze or window change makes every production-waiting job due now; they re-check at claim.
      const freezeOrWindowsChanged = !sameJson(before.releasePolicy.freeze, after.releasePolicy.freeze) || !sameJson(before.releasePolicy.windows, after.releasePolicy.windows);
      await onReleasePolicyChanged(tx, { organizationId: ctx.organizationId, freezeOrWindowsChanged });
    }
    if (before.maxConcurrentRunsPerProject !== after.maxConcurrentRunsPerProject || before.maxConcurrentRuns !== after.maxConcurrentRuns) {
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.ORGANIZATION_SCHEDULING_UPDATED,
        targetType: 'organization',
        targetId: ctx.organizationId,
        metadata: {
          from: { maxConcurrentRunsPerProject: before.maxConcurrentRunsPerProject, maxConcurrentRuns: before.maxConcurrentRuns },
          to: { maxConcurrentRunsPerProject: after.maxConcurrentRunsPerProject, maxConcurrentRuns: after.maxConcurrentRuns },
        },
        ip,
      });
    }
    const changedFields = (['dailyCostLimitUsd', 'requirePlanApproval'] as const).filter((key) => before[key] !== after[key]);
    if (changedFields.length > 0) {
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.ORGANIZATION_SETTINGS_UPDATED,
        targetType: 'organization',
        targetId: ctx.organizationId,
        metadata: {
          changedFields,
          from: { dailyCostLimitUsd: before.dailyCostLimitUsd, requirePlanApproval: before.requirePlanApproval },
          to: { dailyCostLimitUsd: after.dailyCostLimitUsd, requirePlanApproval: after.requirePlanApproval },
        },
        ip,
      });
    }
    return after;
  });
}
