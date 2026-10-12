import { type ArtifactStore, phase6StorageKey, uuidv7 } from '@aico/artifact-store';
import { Prisma, type PrismaClient } from '@aico/database';
import type { Logger } from '@aico/observability';
import {
  AGENT_ROLES,
  type BusinessAnalystRequirementsOutput,
  DEFECT_SOURCES,
  DEFECT_STATUSES,
  isReleaseFixTaskKey,
  type ProductManagerBacklogOutput,
  type QaReleaseVerificationOutput,
  RELEASE_REPORT_MAX_BYTES,
  type ReleaseReport,
  releasePolicySnapshotSchema,
  releaseReportSchema,
  SEVERITIES,
  TERMINAL_RELEASE_STATUSES,
} from '@aico/shared';
import { describeError } from '../describe-error.ts';

/**
 * Phase 6 release report (`release.report` v1, REQ-92, REQ-93): built from the database (and the stored requirements,
 * backlog and QA verification documents), stored write-once under `release-report/<id>.json`, one row per version.
 * Reasons are included; the API nulls them for Viewers. It never leaves the app.
 */

const ENGINEERING_ROLES = new Set(['UI_UX', 'FRONTEND', 'BACKEND', 'SECURITY', 'QA']);
const PLANNING_ROLES = new Set(['CEO', 'BUSINESS_ANALYST', 'PRODUCT_MANAGER', 'ENGINEERING_LEAD']);

const usd = (value: Prisma.Decimal) => value.toFixed(6);
const zeroCounts = <T extends readonly string[]>(values: T) => Object.fromEntries(values.map((v) => [v, 0])) as Record<T[number], number>;

async function readJson<T>(store: ArtifactStore, row: { storageKey: string; sha256: string; sizeBytes: number } | null): Promise<T | null> {
  if (!row) return null;
  try {
    return JSON.parse((await store.get(row.storageKey, row.sha256, { expectedSize: row.sizeBytes })).toString('utf8')) as T;
  } catch {
    return null;
  }
}

export async function buildReleaseReport(prisma: PrismaClient, store: ArtifactStore, releaseId: string, stage: 'verification' | 'final', reportVersion: number): Promise<ReleaseReport> {
  const release = await prisma.release.findUniqueOrThrow({ where: { id: releaseId }, include: { project: { select: { id: true, name: true, createdAt: true } } } });
  const projectId = release.projectId;
  const artifact = (kind: 'requirements' | 'backlog') =>
    prisma.artifact.findFirst({ where: { projectId, kind }, orderBy: { id: 'desc' }, select: { storageKey: true, sha256: true, sizeBytes: true } });
  const requirements = await readJson<BusinessAnalystRequirementsOutput>(store, await artifact('requirements'));
  const backlog = await readJson<ProductManagerBacklogOutput>(store, await artifact('backlog'));
  const tasks = await prisma.task.findMany({
    where: { projectId, OR: [{ assigneeRole: { in: [...ENGINEERING_ROLES] as never } }, { kind: 'release' }] },
    orderBy: { createdAt: 'asc' },
    select: { id: true, delegationKey: true, assigneeRole: true, title: true, status: true, traceIds: true, kind: true },
    take: 500,
  });
  const prs = await prisma.pullRequest.findMany({ where: { projectId }, orderBy: { createdAt: 'desc' }, select: { taskId: true, number: true, status: true, id: true } });
  const latestPr = new Map<string, (typeof prs)[number]>();
  for (const pr of prs) if (!latestPr.has(pr.taskId)) latestPr.set(pr.taskId, pr);
  const acceptedGates = new Set(
    (await prisma.approval.findMany({ where: { projectId, kind: 'quality_gate', status: 'approved' }, select: { subjectId: true } })).map((a) => a.subjectId),
  );
  const gateOf = (taskId: string) => {
    const pr = latestPr.get(taskId);
    if (!pr) return 'none';
    if (pr.status === 'merged') return acceptedGates.has(taskId) ? 'accepted' : 'passed';
    return pr.status;
  };
  const tasksFor = (id: string) => tasks.filter((t) => t.traceIds.includes(id));
  const requirementItems = [
    ...(requirements?.functionalRequirements ?? []).map((r) => ({ id: r.id, statement: r.statement, priority: r.priority as string | null })),
    ...(requirements?.nonFunctionalRequirements ?? []).map((r) => ({ id: r.id, statement: r.statement, priority: null })),
    ...(requirements?.userStories ?? []).map((s) => ({ id: s.id, statement: `As ${s.asA}, I want ${s.iWant}, so that ${s.soThat}`, priority: null })),
  ];
  const stories = (backlog?.epics ?? []).flatMap((e) => e.stories);

  const cycle = await prisma.release.findMany({ where: { taskId: release.taskId }, select: { id: true, candidate: true } });
  const reviews = await prisma.releaseReview.findMany({ where: { releaseId: { in: cycle.map((c) => c.id) } }, orderBy: { createdAt: 'asc' } });
  const candidateOf = new Map(cycle.map((c) => [c.id, c.candidate]));
  const defects = await prisma.defect.findMany({
    where: { projectId },
    select: { id: true, title: true, severity: true, source: true, status: true, resolvedAt: true, resolutionReason: true, resolvedBy: { select: { id: true, name: true } } },
  });
  const byStatus = zeroCounts(DEFECT_STATUSES);
  const bySeverity = zeroCounts(SEVERITIES);
  const bySource = zeroCounts(DEFECT_SOURCES);
  for (const d of defects) {
    byStatus[d.status]++;
    bySeverity[d.severity]++;
    bySource[d.source]++;
  }
  const checks = await prisma.checkRun.findMany({ where: { releaseId }, orderBy: { createdAt: 'asc' }, select: { step: true, status: true, durationMs: true } });
  const deployments = await prisma.deployment.findMany({
    where: { projectId, OR: [{ releaseId }, { fromReleaseId: releaseId }] },
    orderBy: { createdAt: 'asc' },
    include: { environment: { select: { name: true } } },
  });
  const stagingDeploy = [...deployments].reverse().find((d) => d.environment.name === 'staging' && d.action === 'deploy' && d.releaseId === releaseId);
  const smoke = [...checks].reverse().find((c) => c.step === 'smoke');
  const ownReviews = reviews.filter((r) => r.releaseId === releaseId);
  const qaReview = [...ownReviews].reverse().find((r) => r.kind === 'qa_verification');
  const securityReview = [...ownReviews].reverse().find((r) => r.kind === 'security_readiness');
  const qaDoc = qaReview?.documentKey
    ? await readJson<{ output?: QaReleaseVerificationOutput }>(store, { storageKey: qaReview.documentKey, sha256: qaReview.documentSha256 ?? '', sizeBytes: qaReview.documentSizeBytes ?? 0 })
    : null;
  const criteria = qaDoc?.output
    ? qaDoc.output.criteria.reduce((acc, c) => ({ ...acc, [c.status]: acc[c.status] + 1 }), { verified: 0, partially_verified: 0, not_verified: 0, not_testable: 0 })
    : null;
  const failedDeploy = stagingDeploy && (stagingDeploy.status === 'failed' || stagingDeploy.status === 'rolled_back');
  const verification = {
    health: !stagingDeploy ? ('not_run' as const) : failedDeploy && stagingDeploy.failureDetail === 'health_failed' ? ('failed' as const) : ('passed' as const),
    probes: !stagingDeploy || (failedDeploy && stagingDeploy.failureDetail === 'health_failed') ? ('not_run' as const) : failedDeploy && stagingDeploy.failureDetail === 'probes_failed' ? ('failed' as const) : ('passed' as const),
    smoke: !smoke ? ('not_run' as const) : smoke.status === 'passed' ? ('passed' as const) : smoke.status === 'skipped' ? ('skipped' as const) : ('failed' as const),
    smokeCounts: null,
    securityReview: securityReview?.verdict ?? null,
    qaVerification: qaReview?.verdict ?? null,
    criteria,
  };
  const approvals = await prisma.approval.findMany({ where: { projectId }, orderBy: { createdAt: 'asc' }, include: { decidedBy: { select: { id: true, name: true } } } });

  // Cost by stage and by role (CostRecords of the project).
  const costs = await prisma.costRecord.findMany({
    where: { projectId },
    select: { costUsd: true, task: { select: { assigneeRole: true, kind: true, delegationKey: true } }, run: { select: { purpose: true } }, agent: { select: { role: true } } },
  });
  const byStage = { planning: new Prisma.Decimal(0), engineering: new Prisma.Decimal(0), fixRounds: new Prisma.Decimal(0), releaseReviews: new Prisma.Decimal(0) };
  const byRole = new Map<string, Prisma.Decimal>();
  let total = new Prisma.Decimal(0);
  for (const c of costs) {
    // Reported costs only (Phase 7: a call without one, Codex, adds nothing).
    const cost = c.costUsd ?? new Prisma.Decimal(0);
    total = total.plus(cost);
    byRole.set(c.agent.role, (byRole.get(c.agent.role) ?? new Prisma.Decimal(0)).plus(cost));
    if (c.run.purpose === 'release_security_review' || c.run.purpose === 'release_qa_verification') byStage.releaseReviews = byStage.releaseReviews.plus(cost);
    else if (isReleaseFixTaskKey(c.task.delegationKey)) byStage.fixRounds = byStage.fixRounds.plus(cost);
    else if (PLANNING_ROLES.has(c.task.assigneeRole) && c.task.kind !== 'release') byStage.planning = byStage.planning.plus(cost);
    else byStage.engineering = byStage.engineering.plus(cost);
  }
  const plan = approvals.find((a) => a.kind === 'technical_plan' && a.status === 'approved');
  const releasedAt = release.releasedAt;
  const seconds = (from: Date | null | undefined) => (from && releasedAt ? Math.max(0, Math.round((releasedAt.getTime() - from.getTime()) / 1000)) : null);
  const reviewRuns = await prisma.agentRun.findMany({ where: { parentRunId: release.runId, purpose: { in: ['release_security_review', 'release_qa_verification'] } }, select: { startedAt: true, finishedAt: true } });
  const span = (rows: { startedAt: Date | null; finishedAt: Date | null }[]) => {
    const starts = rows.flatMap((r) => (r.startedAt ? [r.startedAt.getTime()] : []));
    const ends = rows.flatMap((r) => (r.finishedAt ? [r.finishedAt.getTime()] : []));
    return starts.length > 0 && ends.length > 0 ? Math.max(0, Math.max(...ends) - Math.min(...starts)) : 0;
  };

  const report: ReleaseReport = {
    schema: 'release.report',
    v: 1,
    stage,
    reportVersion,
    generatedAt: new Date().toISOString(),
    header: {
      project: { id: release.project.id, name: release.project.name },
      releaseId: release.id,
      version: release.version,
      candidate: release.candidate,
      tag: release.tag,
      finalTag: release.finalTag,
      commitSha: release.commitSha,
      status: release.status,
      verdict: (release.verdict as ReleaseReport['header']['verdict']) ?? null,
      policy: releasePolicySnapshotSchema.safeParse(release.policy).data ?? null,
      createdAt: release.createdAt.toISOString(),
      releasedAt: releasedAt?.toISOString() ?? null,
    },
    scope: {
      requirements: requirementItems.slice(0, 300).map((r) => ({
        id: r.id,
        statement: r.statement.slice(0, 2000),
        priority: r.priority,
        taskIds: tasksFor(r.id).map((t) => t.id),
        pullRequests: tasksFor(r.id).flatMap((t) => (latestPr.has(t.id) ? [{ number: (latestPr.get(t.id) as (typeof prs)[number]).number, status: (latestPr.get(t.id) as (typeof prs)[number]).status }] : [])),
      })),
      stories: stories.slice(0, 300).map((s) => ({ id: s.id, title: s.title, priority: s.priority, taskIds: tasksFor(s.id).map((t) => t.id) })),
      tasks: tasks.map((t) => {
        const pr = latestPr.get(t.id);
        return { id: t.id, key: t.delegationKey, role: t.assigneeRole, title: t.title, status: t.status, traceIds: t.traceIds, pullRequest: pr ? { number: pr.number, status: pr.status, gate: gateOf(t.id) } : null };
      }),
    },
    changelog: release.changelog as ReleaseReport['changelog'],
    quality: {
      releaseReviews: reviews.map((r) => ({ candidate: candidateOf.get(r.releaseId) ?? r.candidate, kind: r.kind, verdict: r.verdict, counts: r.counts as ReleaseReport['quality']['releaseReviews'][number]['counts'] })),
      defects: { byStatus, bySeverity, bySource },
      acceptedRisks: defects
        .filter((d) => d.status === 'accepted' || d.status === 'wont_fix')
        .slice(0, 500)
        .map((d) => ({ defectId: d.id, title: d.title, severity: d.severity, source: d.source, status: d.status, resolvedBy: d.resolvedBy, resolvedAt: d.resolvedAt?.toISOString() ?? null, reason: d.resolutionReason })),
    },
    checks: checks.map((c) => ({ step: c.step, status: c.status, durationMs: c.durationMs })),
    verification,
    approvals: approvals.map((a) => ({ kind: a.kind, status: a.status, decidedBy: a.decidedBy, decidedAt: a.decidedAt?.toISOString() ?? null, reason: a.reason })),
    deployments: deployments.map((d) => ({ environment: d.environment.name, action: d.action, trigger: d.trigger as 'manual', status: d.status, durationMs: d.durationMs, createdAt: d.createdAt.toISOString(), reason: d.reason })),
    cost: {
      totalUsd: usd(total),
      byStage: { planning: usd(byStage.planning), engineering: usd(byStage.engineering), fixRounds: usd(byStage.fixRounds), releaseReviews: usd(byStage.releaseReviews) },
      byRole: Object.fromEntries(AGENT_ROLES.flatMap((role) => (byRole.has(role) ? [[role, usd(byRole.get(role) as Prisma.Decimal)]] : []))),
    },
    time: {
      projectCreatedAt: release.project.createdAt.toISOString(),
      technicalPlanApprovedAt: plan?.decidedAt?.toISOString() ?? null,
      releasedAt: releasedAt?.toISOString() ?? null,
      leadTimeFromProjectSeconds: seconds(release.project.createdAt),
      leadTimeFromPlanSeconds: seconds(plan?.decidedAt),
      stages: [
        { name: 'checks', durationMs: checks.filter((c) => c.step !== 'package' && c.step !== 'smoke').reduce((sum, c) => sum + c.durationMs, 0) },
        { name: 'package', durationMs: checks.filter((c) => c.step === 'package').reduce((sum, c) => sum + c.durationMs, 0) },
        { name: 'staging_deploy', durationMs: stagingDeploy?.durationMs ?? 0 },
        { name: 'reviews', durationMs: span(reviewRuns) },
      ],
    },
  };
  return releaseReportSchema.parse(report);
}

export interface PreparedReport {
  id: string;
  organizationId: string;
  projectId: string;
  releaseId: string;
  version: number;
  stage: 'verification' | 'final';
  documentKey: string;
  documentSha256: string;
  documentSizeBytes: number;
}

/** Builds and stores a report version (the object before its row: an orphan on failure, never a row without content). */
export async function prepareReleaseReport(prisma: PrismaClient, store: ArtifactStore, releaseId: string, stage: 'verification' | 'final'): Promise<PreparedReport> {
  const release = await prisma.release.findUniqueOrThrow({ where: { id: releaseId }, select: { organizationId: true, projectId: true } });
  const latest = await prisma.releaseReport.aggregate({ where: { releaseId }, _max: { version: true } });
  const version = (latest._max.version ?? 0) + 1;
  let report = await buildReleaseReport(prisma, store, releaseId, stage, version);
  let bytes = Buffer.from(JSON.stringify(report), 'utf8');
  if (bytes.length > RELEASE_REPORT_MAX_BYTES) {
    report = { ...report, scope: { requirements: report.scope.requirements.slice(0, 50), stories: report.scope.stories.slice(0, 50), tasks: report.scope.tasks.slice(0, 100) } };
    bytes = Buffer.from(JSON.stringify(report), 'utf8');
  }
  const id = uuidv7();
  const key = phase6StorageKey('release-report', { organizationId: release.organizationId, projectId: release.projectId, id });
  const stored = await store.put(key, bytes);
  return { id, organizationId: release.organizationId, projectId: release.projectId, releaseId, version, stage, documentKey: key, documentSha256: stored.sha256, documentSizeBytes: stored.size };
}

export async function insertReleaseReport(tx: Prisma.TransactionClient, report: PreparedReport): Promise<void> {
  await tx.releaseReport.create({ data: report });
  // F9: the release leaves the pending-final-report index with the row that ends it.
  if (report.stage === 'final') await tx.release.updateMany({ where: { id: report.releaseId, finalReportAt: null }, data: { finalReportAt: new Date() } });
}

/**
 * REQ-93, A-33: every terminal release gets a final report version. Terminal statuses are reached in the worker and in
 * the API (a rejected approval, a cancelled project); only the worker writes the store, so it writes the missing final
 * reports here (the monitor tick and the end of every release run). Returns how many it wrote.
 *
 * F9: releases are taken fewest failed attempts first (then oldest), from a partial index of terminal releases without
 * a final report; a failure is counted on the release (`finalReportAttempts`, `finalReportFailedAt`) and logged at warn,
 * so releases whose report keeps failing move behind the others instead of holding every tick's slots.
 */
export async function writePendingFinalReports(prisma: PrismaClient, store: ArtifactStore, options: { limit?: number; logger?: Logger } = {}): Promise<number> {
  const pending = await prisma.release.findMany({
    where: { status: { in: [...TERMINAL_RELEASE_STATUSES] }, finalReportAt: null },
    orderBy: [{ finalReportAttempts: 'asc' }, { updatedAt: 'asc' }, { id: 'asc' }],
    take: options.limit ?? 20,
    select: { id: true, organizationId: true, finalReportAttempts: true },
  });
  let written = 0;
  for (const release of pending) {
    try {
      const prepared = await prepareReleaseReport(prisma, store, release.id, 'final');
      await prisma.$transaction((tx) => insertReleaseReport(tx, prepared));
      written++;
    } catch (error) {
      // A concurrent writer took the version, or the store failed: counted, and tried again after the others.
      await prisma.$executeRaw`
        UPDATE "Release" SET "finalReportAttempts" = "finalReportAttempts" + 1, "finalReportFailedAt" = now()
        WHERE id = ${release.id}::uuid AND "finalReportAt" IS NULL`.catch(() => 0);
      options.logger?.warn({ organizationId: release.organizationId, releaseId: release.id, attempts: release.finalReportAttempts + 1, error: describeError(error) }, 'The final release report could not be written');
    }
  }
  return written;
}
