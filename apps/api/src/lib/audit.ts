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

/** Only these non-personal metadata keys are shown to viewers; anything new stays hidden until listed here. */
const VIEWER_VISIBLE_METADATA_KEYS = new Set([
  'name',
  'role',
  'from',
  'to',
  'changedFields',
  'enabled',
  'departmentId',
  'parentDepartmentId',
  'version',
  'agentId',
  'superseded',
  'fromOrganizationId',
  'reason',
  'projectId',
  // Work content, visible to every member like briefs (A-22).
  'projectName',
  'taskTitle',
  // ADR 0019 (C-18): MCP connections and imports. Not `host`: a URL may carry tenant identifiers (C-24).
  'provider',
  'itemCount',
  'authType',
  'changes',
]);

/** Viewers get a redacted view: no client IP and no personal identifiers in metadata. */
export function toAuditLogEntry(row: AuditRowWithActor, options: { redact?: boolean } = {}): AuditLogEntry {
  const metadata = isJsonObject(row.metadata) ? row.metadata : {};
  if (options.redact) {
    return {
      id: row.id,
      action: row.action,
      targetType: row.targetType,
      targetId: row.targetId,
      metadata: Object.fromEntries(Object.entries(metadata).filter(([key]) => VIEWER_VISIBLE_METADATA_KEYS.has(key))),
      actor: row.actor,
      ip: null,
      createdAt: row.createdAt.toISOString(),
    };
  }
  return {
    id: row.id,
    action: row.action,
    targetType: row.targetType,
    targetId: row.targetId,
    metadata,
    actor: row.actor,
    ip: row.ip,
    createdAt: row.createdAt.toISOString(),
  };
}
