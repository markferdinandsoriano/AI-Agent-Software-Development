import type { Prisma } from '@aico/database';
import { hasAtLeastRole, type MemberRole } from '@aico/shared';
import { forbidden } from './errors.ts';

/** Serializes check-then-write sequences (unique names, single CEO, last owner) within one organization.
 * FOR NO KEY UPDATE serializes lockers without blocking FK-referencing inserts such as AuditLog rows. */
export async function lockOrganization(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR NO KEY UPDATE`;
}

/** Locks one agent row so concurrent config edits get sequential version numbers. Returns false if not found.
 * Lock order: organization first, then agent. */
export async function lockAgent(tx: Prisma.TransactionClient, organizationId: string, agentId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Agent" WHERE id = ${agentId}::uuid AND "organizationId" = ${organizationId}::uuid FOR NO KEY UPDATE`;
  return rows.length === 1;
}

/**
 * Locks one MCP connection row of the organization (ADR 0019); false when it is not there. Lock order: organization,
 * then connection (the same order as `enqueueIntegrationJob`, which re-takes this lock).
 */
export async function lockMcpConnection(tx: Prisma.TransactionClient, organizationId: string, connectionId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "McpConnection" WHERE id = ${connectionId}::uuid AND "organizationId" = ${organizationId}::uuid FOR NO KEY UPDATE`;
  return rows.length === 1;
}

/** Re-reads the actor's role inside the locked transaction (the session's copy may be stale).
 * Throws 403 when the actor is no longer an admin of the organization. */
export async function lockedActorRole(
  tx: Prisma.TransactionClient,
  ctx: { userId: string; organizationId: string },
): Promise<MemberRole> {
  const membership = await tx.membership.findFirst({
    where: { userId: ctx.userId, organizationId: ctx.organizationId },
    select: { role: true },
  });
  if (!membership || !hasAtLeastRole(membership.role, 'ADMIN')) throw forbidden();
  return membership.role;
}

/**
 * Serializes changes to one project's repository (link, retry, remove, target branch) with the orchestrator, which takes
 * the same lock before it creates a repository or starts runs. Lock order: organization → project → repository.
 */
export async function lockProject(tx: Prisma.TransactionClient, organizationId: string, projectId: string): Promise<boolean> {
  const rows = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Project" WHERE id = ${projectId}::uuid AND "organizationId" = ${organizationId}::uuid FOR NO KEY UPDATE`;
  return rows.length === 1;
}
