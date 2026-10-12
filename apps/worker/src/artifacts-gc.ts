import { type ArtifactStoreMaintenance, collectOrphans } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';

/** Objects younger than this are never swept, so GC cannot race a completion still in flight (REQ-18, A-16). */
export const ARTIFACT_GC_GRACE_MS = 24 * 60 * 60 * 1000;
/** Deleting more than this share of the stored objects needs `--force` (S1): a wrong database or root looks like this. */
export const ARTIFACT_GC_MAX_DELETE_RATIO = 0.5;

export interface ArtifactsGcResult {
  /** Files seen (objects and temp files) and, of those, artifact objects. */
  scanned: number;
  scannedObjects: number;
  /** Orphans older than the grace period (relative paths). */
  orphans: string[];
  /** What was deleted (empty unless `apply` and not refused). */
  deleted: string[];
  /** True when `apply` was refused because more than half of the objects would go (pass `force`). */
  refused: boolean;
}

/**
 * `pnpm artifacts:gc`: finds store objects that no Artifact row references (orphans left when a run's result was not
 * accepted or its completion transaction failed, ADR 0009) and temp files of interrupted writes, older than the grace
 * period. Lists only by default; deletes with `apply`, and then only when at most half of the stored objects would be
 * deleted, unless `force` (S1).
 */
export async function runArtifactsGc(options: {
  prisma: PrismaClient;
  store: ArtifactStoreMaintenance;
  apply: boolean;
  force?: boolean;
  graceMs?: number;
  now?: Date;
}): Promise<ArtifactsGcResult> {
  const sweep = (dryRun: boolean) =>
    collectOrphans({
      store: options.store,
      dryRun,
      graceMs: options.graceMs ?? ARTIFACT_GC_GRACE_MS,
      now: options.now,
      // Artifact rows reference `artifact/*.json` objects; CheckRun rows reference `check-log/*.log` (Phase 4, A-14);
      // PullRequestReview rows `review/*.json` and DependencyAudit rows `audit/*.json` (Phase 5, REQ-6, A-28).
      isReferenced: async (keys) => {
        const list = [...keys];
        // Phase 6 (REQ-11): ReleaseReview, ReleaseReport, Release manifests and Deployment logs.
        const [artifacts, logs, reviews, audits, releaseReviews, releaseReports, manifests, deploymentLogs] = await Promise.all([
          options.prisma.artifact.findMany({ where: { storageKey: { in: list } }, select: { storageKey: true } }),
          options.prisma.checkRun.findMany({ where: { logKey: { in: list } }, select: { logKey: true } }),
          options.prisma.pullRequestReview.findMany({ where: { documentKey: { in: list } }, select: { documentKey: true } }),
          options.prisma.dependencyAudit.findMany({ where: { logKey: { in: list } }, select: { logKey: true } }),
          options.prisma.releaseReview.findMany({ where: { documentKey: { in: list } }, select: { documentKey: true } }),
          options.prisma.releaseReport.findMany({ where: { documentKey: { in: list } }, select: { documentKey: true } }),
          options.prisma.release.findMany({ where: { manifestKey: { in: list } }, select: { manifestKey: true } }),
          options.prisma.deployment.findMany({ where: { logKey: { in: list } }, select: { logKey: true } }),
        ]);
        return new Set([
          ...artifacts.map((row) => row.storageKey),
          ...logs.map((row) => row.logKey),
          ...reviews.flatMap((row) => (row.documentKey ? [row.documentKey] : [])),
          ...audits.map((row) => row.logKey),
          ...releaseReviews.flatMap((row) => (row.documentKey ? [row.documentKey] : [])),
          ...releaseReports.map((row) => row.documentKey),
          ...manifests.flatMap((row) => (row.manifestKey ? [row.manifestKey] : [])),
          ...deploymentLogs.flatMap((row) => (row.logKey ? [row.logKey] : [])),
        ]);
      },
    });
  const plan = await sweep(true);
  const base = { scanned: plan.scanned, scannedObjects: plan.scannedObjects, orphans: plan.deleted };
  if (!options.apply) return { ...base, deleted: [], refused: false };
  if (plan.scannedObjects > 0 && plan.deletedObjects / plan.scannedObjects > ARTIFACT_GC_MAX_DELETE_RATIO && !options.force) {
    return { ...base, deleted: [], refused: true };
  }
  const applied = await sweep(false);
  return { ...base, deleted: applied.deleted, refused: false };
}
