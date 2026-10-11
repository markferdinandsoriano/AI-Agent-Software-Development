import type { PrismaClient } from '@aico/database';
import { AUDIT_ACTIONS, type OrganizationSettings, type UpdateOrganizationSettingsBody } from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';

const settingsSelect = { dailyCostLimitUsd: true, requirePlanApproval: true } as const;

function toSettings(row: { dailyCostLimitUsd: { toFixed(digits: number): string } | null; requirePlanApproval: boolean }): OrganizationSettings {
  return { dailyCostLimitUsd: row.dailyCostLimitUsd?.toFixed(2) ?? null, requirePlanApproval: row.requirePlanApproval };
}

export async function getSettings(prisma: PrismaClient, ctx: OrgContext): Promise<OrganizationSettings> {
  return toSettings(await prisma.organization.findUniqueOrThrow({ where: { id: ctx.organizationId }, select: settingsSelect }));
}

/**
 * PATCH /organization/settings (OWNER, REQ-19). Takes effect for the next claim and the next plan; existing
 * approvals are unaffected and lowering the limit pauses nothing by itself (A-18).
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
        },
        select: settingsSelect,
      }),
    );
    const changedFields = (Object.keys(after) as (keyof OrganizationSettings)[]).filter((key) => before[key] !== after[key]);
    if (changedFields.length > 0) {
      await recordAudit(tx, {
        organizationId: ctx.organizationId,
        actorUserId: ctx.userId,
        action: AUDIT_ACTIONS.ORGANIZATION_SETTINGS_UPDATED,
        targetType: 'organization',
        targetId: ctx.organizationId,
        metadata: { changedFields, from: before, to: after },
        ip,
      });
    }
    return after;
  });
}
