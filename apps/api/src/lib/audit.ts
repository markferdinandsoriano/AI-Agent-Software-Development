import type { AuditLog, Prisma } from '@aico/database';
import type { AuditAction, AuditLogEntry, AuditTargetType } from '@aico/shared';

export interface AuditEntryInput {
  organizationId: string;
  actorUserId: string | null;
  action: AuditAction;
  targetType: AuditTargetType;
  targetId?: string | null;
  metadata?: Prisma.InputJsonObject;
  ip?: string | null;
}

export async function recordAudit(db: Prisma.TransactionClient, entry: AuditEntryInput): Promise<void> {
  await db.auditLog.create({
    data: {
      organizationId: entry.organizationId,
      actorUserId: entry.actorUserId,
      action: entry.action,
      targetType: entry.targetType,
      targetId: entry.targetId ?? null,
      metadata: entry.metadata ?? {},
      ip: entry.ip ?? null,
    },
  });
}

export const auditActorInclude = { actor: { select: { id: true, name: true } } } as const;
export type AuditRowWithActor = AuditLog & { actor: { id: string; name: string } | null };

function isJsonObject(value: Prisma.JsonValue): value is Prisma.JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function toAuditLogEntry(row: AuditRowWithActor): AuditLogEntry {
  return {
    id: row.id,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata: isJsonObject(row.metadata) ? row.metadata : {},
    actor: row.actor,
    ip: row.ip,
    createdAt: row.createdAt.toISOString(),
  };
}
