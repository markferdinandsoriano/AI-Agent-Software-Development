import type { Prisma, PrismaClient } from '@aico/database';
import type { EnvironmentStatus, ReleasePhase, ReleaseVerdict, TaskRelease } from '@aico/shared';

type Db = PrismaClient | Prisma.TransactionClient;

/**
 * Phase 6 (REQ-110): each release task's latest candidate (newest `createdAt`), with its project's environments. One
 * query for the releases and one for the environments, whatever the number of tasks.
 */
export async function latestTaskReleases(db: Db, organizationId: string, releaseTaskIds: readonly string[]): Promise<Map<string, TaskRelease>> {
  const map = new Map<string, TaskRelease>();
  if (releaseTaskIds.length === 0) return map;
  const rows = await db.release.findMany({
    where: { organizationId, taskId: { in: [...releaseTaskIds] } },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    distinct: ['taskId'],
    select: { id: true, taskId: true, projectId: true, version: true, candidate: true, tag: true, status: true, phase: true, verdict: true, fixRound: true },
  });
  const envs = await db.environment.findMany({
    where: { organizationId, projectId: { in: [...new Set(rows.map((r) => r.projectId))] } },
    orderBy: { name: 'asc' },
    select: { id: true, projectId: true, name: true, status: true },
  });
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
    });
  }
  return map;
}
