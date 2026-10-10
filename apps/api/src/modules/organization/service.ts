import type { Prisma, PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, DEFAULT_QUALITY_POLICY, type OrganizationSettings, qualityPolicySchema, type QualityPolicyDto, type UpdateOrganizationSettingsBody } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';

const settingsSelect = { dailyCostLimitUsd: true, requirePlanApproval: true, qualityPolicy: true } as const;

/** The stored policy (Zod-validated; a malformed row reads as the default rather than leaking keys). */
function toPolicy(value: Prisma.JsonValue): QualityPolicyDto {
  const parsed = qualityPolicySchema.safeParse(value);
  return parsed.success ? parsed.data : DEFAULT_QUALITY_POLICY;
}

function toSettings(row: { dailyCostLimitUsd: { toFixed(digits: number): string } | null; requirePlanApproval: boolean; qualityPolicy: Prisma.JsonValue }): OrganizationSettings {
  return { dailyCostLimitUsd: row.dailyCostLimitUsd?.toFixed(2) ?? null, requirePlanApproval: row.requirePlanApproval, qualityPolicy: toPolicy(row.qualityPolicy) };
}

const samePolicy = (a: QualityPolicyDto, b: QualityPolicyDto) => (Object.keys(a) as (keyof QualityPolicyDto)[]).every((key) => a[key] === b[key]);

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
    const after = toSettings(
      await tx.organization.update({
        where: { id: ctx.organizationId },
        data: {
          ...(body.dailyCostLimitUsd !== undefined ? { dailyCostLimitUsd: body.dailyCostLimitUsd } : {}),
          ...(body.requirePlanApproval !== undefined ? { requirePlanApproval: body.requirePlanApproval } : {}),
          ...(body.qualityPolicy !== undefined ? { qualityPolicy: body.qualityPolicy } : {}),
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
