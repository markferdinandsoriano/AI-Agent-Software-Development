import { type ArtifactStoreMaintenance, collectOrphans } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';

/** Objects younger than this are never swept, so GC cannot race a completion still in flight (REQ-18, A-16). */
export const ARTIFACT_GC_GRACE_MS = 24 * 60 * 60 * 1000;

/**
 * `pnpm artifacts:gc`: deletes store objects that no Artifact row references (orphans left when a run's result was
 * not accepted, or its completion transaction failed, ADR 0009) and temp files of interrupted writes, older than the
 * grace period. `dryRun` lists them without deleting.
 */
export function runArtifactsGc(options: {
  prisma: PrismaClient;
  store: ArtifactStoreMaintenance;
  dryRun: boolean;
  graceMs?: number;
  now?: Date;
}): Promise<{ scanned: number; deleted: string[] }> {
  return collectOrphans({
    store: options.store,
    dryRun: options.dryRun,
    graceMs: options.graceMs ?? ARTIFACT_GC_GRACE_MS,
    now: options.now,
    isReferenced: async (keys) => {
      const rows = await options.prisma.artifact.findMany({ where: { storageKey: { in: [...keys] } }, select: { storageKey: true } });
      return new Set(rows.map((row) => row.storageKey));
    },
  });
}
