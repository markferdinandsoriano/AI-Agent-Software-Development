import type { PrismaClient } from '@aico/database';
import { type SecretFinding, secretScanReport } from '@aico/git-provider';
import type { CheckRunTrigger } from '@aico/shared';
import type { QualityRunRef, StoreCheckRun } from './check-records.ts';
import { secretFingerprint } from './defects.ts';

export interface SecretsRecordDeps {
  prisma: PrismaClient;
  storeCheckRun: StoreCheckRun;
}

/**
 * The `secrets` record (REQ-20): passed (blocking hits never get here), the redacted report as its log, non-blocking
 * hits as open defects (one per fingerprint and pull request; the value is never stored).
 */
export async function recordSecrets(
  deps: SecretsRecordDeps,
  run: QualityRunRef,
  ctx: { pullRequestId: string; repositoryId: string; head: string; trigger: CheckRunTrigger; findings: SecretFinding[] },
): Promise<void> {
  await deps.storeCheckRun({
    pullRequestId: ctx.pullRequestId,
    head: ctx.head,
    step: 'secrets',
    status: 'passed',
    trigger: ctx.trigger,
    durationMs: 0,
    exitCode: null,
    timeoutSeconds: null,
    log: Buffer.from(secretScanReport(ctx.findings, run.policy.blockSeverity), 'utf8'),
    logTruncated: false,
    summary: ctx.findings.length === 0 ? 'No secrets found.' : `${ctx.findings.length} non-blocking finding(s), tracked as defects.`,
  });
  if (ctx.findings.length === 0) return;
  const existing = new Set(
    (await deps.prisma.defect.findMany({ where: { pullRequestId: ctx.pullRequestId, source: 'secrets', status: 'open' }, select: { fingerprint: true } })).map((d) => d.fingerprint),
  );
  const fresh = ctx.findings
    .map((f) => ({ f, fingerprint: secretFingerprint({ ruleId: f.ruleId, path: f.path, fingerprint12: f.fingerprint12 }) }))
    .filter(({ fingerprint }) => !existing.has(fingerprint) && existing.add(fingerprint));
  if (fresh.length === 0) return;
  await deps.prisma.defect.createMany({
    data: fresh.map(({ f, fingerprint }) => ({
      organizationId: run.organizationId,
      projectId: run.projectId,
      repositoryId: ctx.repositoryId,
      taskId: run.taskId,
      pullRequestId: ctx.pullRequestId,
      runId: run.runId,
      source: 'secrets' as const,
      severity: f.severity,
      category: 'secrets',
      title: `Possible secret (${f.ruleId}) in ${f.path.slice(0, 150)}`.slice(0, 200),
      description: `The secret scanner matched rule ${f.ruleId} ${f.line === 0 ? `in the file name ${f.path} (masked)` : `at ${f.path}:${f.line}`}. The value is never stored.`.slice(0, 2000),
      recommendation: 'Move the value to configuration read at runtime, or confirm it is not a secret.',
      path: f.path.startsWith('agent:') ? null : f.path,
      line: f.path.startsWith('agent:') || f.line < 1 ? null : f.line,
      fingerprint,
      blocking: false,
      remediable: false,
      round: 0,
      ruleId: f.ruleId,
      preview: f.preview.slice(0, 100),
    })),
  });
}
