import type { Prisma, PrismaClient } from '@aico/database';
import type { EnvironmentStatus, ModelProvider, ReleasePhase, ReleaseStatus, ReleaseVerdict, TaskRelease } from '@aico/shared';
import { type Exhaustion, loadExhaustion, releaseWaitingFor } from '../../lib/usage-windows.ts';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Phase 6 (REQ-110): each release task's latest candidate (newest `createdAt`), with its project's environments. One
 * query for the releases and one for the environments, whatever the number of tasks. The releases query is a SQL
 * `DISTINCT ON` over the (taskId) index (F7): Prisma's `distinct` would fetch every candidate and filter in memory.
 */
export async function latestTaskReleases(db: Db, organizationId: string, releaseTaskIds: readonly string[], exhaustion?: Exhaustion | null): Promise<Map<string, TaskRelease>> {
  const map = new Map<string, TaskRelease>();
  if (releaseTaskIds.length === 0) return map;
  const rows = await db.$queryRaw<
    { id: string; taskId: string; projectId: string; version: string; candidate: number; tag: string; status: ReleaseStatus; phase: string | null; verdict: string | null; fixRound: number; waitingProvider: ModelProvider | null }[]
  >`
    SELECT DISTINCT ON ("taskId") id, "taskId", "projectId", version, candidate, tag, status::text AS status, phase, verdict, "fixRound",
           "waitingProvider"::text AS "waitingProvider"
    FROM "Release"
    WHERE "organizationId" = ${organizationId}::uuid AND "taskId" = ANY(${[...releaseTaskIds]}::uuid[])
    ORDER BY "taskId", "createdAt" DESC, id DESC`;
  const envs = await db.environment.findMany({
    where: { organizationId, projectId: { in: [...new Set(rows.map((r) => r.projectId))] } },
    orderBy: { name: 'asc' },
    select: { id: true, projectId: true, name: true, status: true },
  });
  // Phase 7 (REQ-47): the window query only when a release waits for a usage window (and the caller has none loaded).
  const windows = exhaustion !== undefined ? exhaustion : rows.some((r) => r.phase === 'waiting_for_usage_window') ? await loadExhaustion(db) : null;
  for (const row of rows) {
    map.set(row.taskId, {
      releaseId: row.id,
      version: row.version,
      candidate: row.candidate,
      tag: row.tag,
      status: row.status,
      phase: row.phase as ReleasePhase | null,
      verdict: row.verdict as ReleaseVerdict | null,
      fixRound: row.fixRound,
      environments: envs.filter((e) => e.projectId === row.projectId).map((e) => ({ id: e.id, name: e.name, status: e.status as EnvironmentStatus })),
      waitingFor: releaseWaitingFor(row, windows),
    });
  }
  return map;
}
