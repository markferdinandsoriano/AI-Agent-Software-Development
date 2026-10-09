import type { Prisma } from '@aico/database';

/** Serializes check-then-write sequences (unique names, single CEO, last owner) within one organization. */
export async function lockOrganization(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR UPDATE`;
}
