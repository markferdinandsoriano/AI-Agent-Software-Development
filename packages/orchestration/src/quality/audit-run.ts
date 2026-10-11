import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { RuntimeEvent } from '@aico/agent-runtime';
import { type ArtifactStore, auditLogStorageKey, uuidv7 } from '@aico/artifact-store';
import type { Prisma, PrismaClient } from '@aico/database';
import { CappedLog, type SandboxRunner } from '@aico/execution-sandbox';
import type { GitWorkspace } from '@aico/git-provider';
import { type CheckRunStatus, type CheckRunTrigger, severityAtLeast } from '@aico/shared';
import { cancelled, Fatal } from '../fatal.ts';
import { lockProject } from '../queue.ts';
import { type Advisory, parseAuditReport } from './audit.ts';
import type { QualityRunRef, StoreCheckRun } from './check-records.ts';
import { auditFingerprint, severityCounts } from './defects.ts';

const AUDIT_CACHE_HOURS = 24;
const AUDIT_STALE_DAYS = 7;
const AUDIT_LOG_MAX_BYTES = 256 * 1024;
/** The audit container's own cap (P-5): a manifest-only `npm audit` needs seconds; a hung registry must not take 5 min. */
export const AUDIT_TIMEOUT_MAX_MS = 60_000;
const TX_OPTIONS = { timeout: 15_000, maxWait: 10_000 } as const;

export interface DependencyAuditDeps {
  prisma: PrismaClient;
  artifactStore: ArtifactStore;
  sandbox: SandboxRunner;
  /** The sandbox step limit; the audit container gets at most min(this, 60 s, the time left). */
  stepTimeoutMs: number;
  storeCheckRun: StoreCheckRun;
}

/**
 * The dependency audit (REQ-26, REQ-27): `lockfileSha256` from git; a result under 24 h old is reused; otherwise the
 * manifest-only container runs; a failed run falls back to a result up to 7 days old (stale), else `error` (fail
 * closed). Advisories at or above the policy's severity become repository-scoped defects; an accepted or won't-fix one
 * does not block; a fixed or obsolete one that is reported again becomes a new open defect (S5-3); an open one missing
 * from this audit becomes fixed. The container gets min(step timeout, 60 s) (P-5).
 */
export async function runDependencyAudit(
  deps: DependencyAuditDeps,
  run: QualityRunRef,
  ws: GitWorkspace,
  ctx: {
    /** The pull request it runs for, or null for a release's audit (Phase 6, with `releaseId`). */
    pullRequestId: string | null;
    releaseId?: string | null;
    repositoryId: string;
    head: string;
    trigger: CheckRunTrigger;
    deadline: number;
    signal: AbortSignal;
    emit: (t: RuntimeEvent['type'], p: Record<string, unknown>) => void;
  },
): Promise<{ error: boolean; blockingIds: string[]; fingerprints: string[] }> {
  const { prisma } = deps;
  const record = (status: CheckRunStatus, summary: string, log: Buffer, durationMs: number, timeoutSeconds: number | null, exitCode: number | null = null) =>
    deps.storeCheckRun({ pullRequestId: ctx.pullRequestId, releaseId: ctx.releaseId ?? null, head: ctx.head, step: 'audit', status, trigger: ctx.trigger, durationMs, exitCode, timeoutSeconds, log, logTruncated: false, summary });
  if (!run.policy.audit) {
    await record('skipped', 'Off by policy.', Buffer.from('The dependency audit is off in the quality policy snapshot.\n'), 0, null);
    return { error: false, blockingIds: [], fingerprints: [] };
  }
  const started = Date.now();
  const lockfile = await ws.readBlob(ctx.head, 'package-lock.json');
  if (!lockfile) {
    await record('error', 'The commit has no package-lock.json.', Buffer.from('No package-lock.json at the head.\n'), 0, null);
    return { error: true, blockingIds: [], fingerprints: [] };
  }
  const lockfileSha256 = createHash('sha256').update(lockfile).digest('hex');
  const newest = async (hours: number) =>
    (
      await prisma.$queryRaw<{ id: string; advisories: unknown; ranAt: Date }[]>`
        SELECT id, advisories, "ranAt" FROM "DependencyAudit"
        WHERE "repositoryId" = ${ctx.repositoryId}::uuid AND "lockfileSha256" = ${lockfileSha256} AND status <> 'error'
          AND "ranAt" > now() - ${hours} * interval '1 hour'
        ORDER BY "ranAt" DESC LIMIT 1`
    )[0] ?? null;
  let advisories: Advisory[] | null = null;
  let cached = false;
  let stale: Date | null = null;
  let containerSeconds: number | null = null;
  let exitCode: number | null = null;
  let log: Buffer = Buffer.alloc(0);
  const hit = await newest(AUDIT_CACHE_HOURS);
  if (hit) {
    advisories = hit.advisories as Advisory[];
    cached = true;
  } else {
    const scratch = await mkdtemp(path.join(tmpdir(), 'aico-audit-'));
    try {
      // Only the manifests and the lockfile of the head commit, from git (never the workspace, REQ-26).
      const manifests = (await ws.treeEntries(ctx.head)).filter(
        (e) => (e.path === 'package.json' || e.path.endsWith('/package.json') || e.path === 'package-lock.json') && !e.path.includes('node_modules/') && (e.mode === '100644' || e.mode === '100755'),
      );
      for (const manifest of manifests) {
        const bytes = await ws.readBlob(ctx.head, manifest.path);
        if (!bytes) continue;
        const target = path.join(scratch, manifest.path);
        await mkdir(path.dirname(target), { recursive: true, mode: 0o700 });
        await writeFile(target, bytes, { mode: 0o644 });
      }
      const remaining = ctx.deadline - Date.now();
      if (remaining <= 0) throw new Fatal({ category: 'timeout', message: 'The coding run timed out.', retryable: true }, null, 'timed_out');
      const timeoutMs = Math.min(deps.stepTimeoutMs, AUDIT_TIMEOUT_MAX_MS, remaining);
      containerSeconds = Math.max(1, Math.round(timeoutMs / 1000));
      const result = await deps.sandbox.audit({ manifestDir: scratch, runId: run.runId, signal: ctx.signal, timeoutMs }).catch(() => null);
      if (result?.aborted || ctx.signal.aborted) throw cancelled();
      exitCode = result?.exitCode ?? null;
      log = result?.log ?? Buffer.alloc(0);
      const parsed = result?.status === 'completed' ? parseAuditReport(result.report.toString('utf8')) : null;
      if (parsed) {
        advisories = parsed;
        const auditId = uuidv7();
        const key = auditLogStorageKey({ organizationId: run.organizationId, projectId: run.projectId, auditId });
        const capped = new CappedLog(AUDIT_LOG_MAX_BYTES);
        capped.write(result?.report ?? Buffer.alloc(0));
        const stored = await deps.artifactStore.put(key, capped.toBuffer()).catch(() => null);
        if (stored) {
          await prisma.dependencyAudit.create({
            data: {
              id: auditId,
              organizationId: run.organizationId,
              repositoryId: ctx.repositoryId,
              lockfileSha256,
              status: parsed.length > 0 ? 'failed' : 'passed',
              advisories: parsed as unknown as Prisma.InputJsonValue,
              counts: severityCounts(parsed.map((a) => a.severity)),
              logKey: key,
              logSha256: stored.sha256,
              logSizeBytes: stored.size,
            },
          });
        }
      } else {
        const fallback = await newest(AUDIT_STALE_DAYS * 24);
        if (fallback) {
          advisories = fallback.advisories as Advisory[];
          stale = fallback.ranAt;
        }
      }
    } finally {
      await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
    }
  }
  const durationMs = Date.now() - started;
  if (!advisories) {
    await record('error', 'The dependency audit could not run and no result from the last 7 days exists.', log.length > 0 ? log : Buffer.from('npm audit failed.\n'), durationMs, containerSeconds, exitCode);
    ctx.emit('audit.finished', { status: 'error', cached: false, stale: false });
    return { error: true, blockingIds: [], fingerprints: [] };
  }
  const found = advisories;
  const blockingAdvisories = found.filter((a) => severityAtLeast(a.severity, run.policy.blockSeverity));
  const blockingIds = await prisma.$transaction(async (tx) => {
    await lockProject(tx, run.projectId);
    const ids: string[] = [];
    const fingerprints = found.map((a) => auditFingerprint({ advisoryId: a.id, packageName: a.package }));
    for (const advisory of blockingAdvisories) {
      const fingerprint = auditFingerprint({ advisoryId: advisory.id, packageName: advisory.package });
      // S5-3: only an accepted or won't-fix decision suppresses an advisory; one whose defect was fixed or made obsolete
      // and that is reported again blocks again, as a new open defect (the unique index allows only one live row).
      const live = await tx.defect.findFirst({
        where: { repositoryId: ctx.repositoryId, source: 'audit', fingerprint, status: { in: ['open', 'accepted', 'wont_fix'] } },
        select: { id: true, status: true },
      });
      if (live) {
        if (live.status === 'open') ids.push(live.id);
        continue;
      }
      const created = await tx.defect.create({
        data: {
          organizationId: run.organizationId,
          projectId: run.projectId,
          repositoryId: ctx.repositoryId,
          taskId: run.taskId,
          pullRequestId: ctx.pullRequestId,
          runId: run.runId,
          source: 'audit',
          severity: advisory.severity,
          category: 'dependency',
          title: `${advisory.package}: ${advisory.title}`.slice(0, 200),
          description: `npm advisory ${advisory.id} affects ${advisory.package} ${advisory.range}.${advisory.fixAvailable ? ' A fix is available upstream.' : ''}`.slice(0, 2000),
          recommendation: 'Update the dependency in the project template (people, not agents, change dependencies), or accept the risk.',
          fingerprint,
          blocking: true,
          remediable: false,
          findingId: advisory.id,
          advisoryUrl: advisory.url,
        },
        select: { id: true },
      });
      ids.push(created.id);
    }
    // An open audit defect this audit no longer reports is fixed (REQ-27, A-5).
    await tx.defect.updateMany({
      where: { repositoryId: ctx.repositoryId, source: 'audit', status: 'open', fingerprint: { notIn: fingerprints } },
      data: { status: 'fixed', resolvedAt: new Date(), resolvedByRunId: run.runId },
    });
    return ids;
  }, TX_OPTIONS);
  const summary = [
    `${found.length} advisor${found.length === 1 ? 'y' : 'ies'}, ${blockingIds.length} blocking at or above ${run.policy.blockSeverity}`,
    cached ? '(cached result)' : null,
    stale ? `(stale result from ${stale.toISOString().slice(0, 10)})` : null,
  ]
    .filter(Boolean)
    .join(' ');
  const reportLog = Buffer.from(`${summary}\n\n${found.map((a) => `- ${a.severity} ${a.package} ${a.range} advisory ${a.id}${a.url ? ` ${a.url}` : ''}`).join('\n')}\n`, 'utf8');
  await record(blockingIds.length > 0 ? 'failed' : 'passed', summary, reportLog, durationMs, cached || stale ? null : containerSeconds, cached || stale ? null : exitCode);
  ctx.emit('audit.finished', { status: blockingIds.length > 0 ? 'failed' : 'passed', cached, stale: stale !== null, advisoryCount: found.length, blockingAdvisoryCount: blockingIds.length });
  return { error: false, blockingIds, fingerprints: found.map((a) => auditFingerprint({ advisoryId: a.id, packageName: a.package })) };
}
