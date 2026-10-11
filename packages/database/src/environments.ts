import type { Prisma } from './generated/prisma/client.ts';

/**
 * Creates a project's environment row (Phase 6, ADR 0015) with a database-generated id and its network name
 * `aico-env-<id>` (one statement, so the name always matches the id). `port` stays null: the worker allocates it at
 * the first deployment. Returns the existing row's id when one exists for (project, name).
 */
export async function ensureEnvironmentRow(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; projectId: string; name: 'staging' | 'production' },
): Promise<{ id: string; created: boolean }> {
  const inserted = await tx.$queryRaw<{ id: string }[]>`
    INSERT INTO "Environment" (id, "organizationId", "projectId", name, "networkName", "updatedAt")
    SELECT u.id, ${input.organizationId}::uuid, ${input.projectId}::uuid, ${input.name}::"EnvironmentName", 'aico-env-' || u.id::text, now()
    FROM (SELECT gen_random_uuid() AS id) u
    ON CONFLICT ("projectId", name) DO NOTHING
    RETURNING id`;
  if (inserted[0]) return { id: inserted[0].id, created: true };
  const existing = await tx.environment.findUniqueOrThrow({ where: { projectId_name: { projectId: input.projectId, name: input.name } }, select: { id: true } });
  return { id: existing.id, created: false };
}
