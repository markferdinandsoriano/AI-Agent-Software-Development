import type { Prisma } from '@aico/database';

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
