import { type ArtifactReader, ArtifactStoreError } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import {
  type CheckStep,
  checkLogFilename,
  releaseCheckLogFilename,
  type DiffStat,
  diffStatsSchema,
  type EngineerCodeChangeOutput,
  engineerCodeChangeOutputSchema,
  type PullRequestClosedReason,
  type PullRequestDetail,
  type PullRequestSummary,
  INCOMPATIBLE_REASONS,
  RETARGET_FAILURE_DETAILS,
  type RepositoryDetail,
  type RepositoryDetailQuery,
  type RepositoryListQuery,
  type RepositoryListResponse,
  type RepositorySummary,
  type RunFailureDetail,
  SEVERITIES,
  summarizeChecks,
  TASK_MAX_ATTEMPTS,
} from '@aico/shared';
import { Prisma } from '@aico/database';
import { formatUsd } from '../projects/mappers.ts';
import { pullRequestGates } from './gates.ts';
import type { FastifyBaseLogger } from 'fastify';
import { AppError, notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { checkSummaries, mergeStateOf, summaryStepsFor } from './pull-requests.ts';
import { targetChangeBlockedReason } from './target-branch.ts';

/**
 * Repositories, pull requests and check logs (Phase 4): read-only, organization-scoped, from the database and the
 * artifact store only. The worker alone runs git and writes these rows (dependency rule).
 */

export const repositoryInclude = { project: { select: { id: true, name: true, status: true } } } as const;

async function counts(prisma: PrismaClient | Prisma.TransactionClient, organizationId: string, repositoryIds: string[]) {
  const rows =
    repositoryIds.length === 0
      ? []
      : await prisma.pullRequest.groupBy({ by: ['repositoryId', 'status'], where: { organizationId, repositoryId: { in: repositoryIds } }, _count: { _all: true } });
  const map = new Map<string, { open: number; merged: number; closed: number }>();
  for (const id of repositoryIds) map.set(id, { open: 0, merged: 0, closed: 0 });
  for (const row of rows) {
    const entry = map.get(row.repositoryId);
    if (entry) entry[row.status] = row._count._all;
  }
  return map;
}

export type RepositoryRow = Awaited<ReturnType<PrismaClient['repository']['findFirstOrThrow']>> & { project: { id: string; name: string; status: RepositorySummary['project']['status'] } };

function capabilitiesOf(value: unknown): RepositorySummary['checkCapabilities'] {
  const row = typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
  return row && typeof row.lint === 'boolean' && typeof row.smoke === 'boolean' ? { lint: row.lint, smoke: row.smoke } : null;
}

function oneOf<T extends string>(values: readonly T[], value: string | null): T | null {
  return value !== null && (values as readonly string[]).includes(value) ? (value as T) : null;
}

/** The API shape of a repository row; `secretSalt`, `githubRepositoryId` and the merge lease never leave the server. */
export function toSummary(row: RepositoryRow, prCounts: { open: number; merged: number; closed: number }): RepositorySummary {
  return {
    id: row.id,
    project: row.project,
    provider: row.provider,
    origin: row.origin,
    name: row.name,
    defaultBranch: row.defaultBranch,
    targetBranch: row.targetBranch,
    pendingTargetBranch: row.pendingTargetBranch,
    githubOwner: row.githubOwner,
    retargetFailureDetail: oneOf(RETARGET_FAILURE_DETAILS, row.retargetFailureDetail),
    retargetFailedBranch: row.retargetFailedBranch,
    retargetFailedAt: row.retargetFailedAt?.toISOString() ?? null,
    incompatibleReason: oneOf(INCOMPATIBLE_REASONS, row.incompatibleReason),
    createdTargetBranch: row.createdTargetBranch,
    checkCapabilities: capabilitiesOf(row.checkCapabilities),
    status: row.status,
    externalUrl: row.externalUrl,
    templateVersion: row.templateVersion,
    pullRequestCounts: prCounts,
    mainSha: row.mainSha,
    failureDetail: row.failureDetail as RunFailureDetail | null,
    provisioningTaskId: row.provisioningTaskId,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

/** One repository's summary (after a link, retry or target change); 404 when it is not the organization's. */
export async function loadRepositorySummary(db: PrismaClient | Prisma.TransactionClient, organizationId: string, id: string): Promise<RepositorySummary> {
  const row = await db.repository.findFirst({ where: { id, organizationId }, include: repositoryInclude });
  if (!row) throw notFound('Repository');
  const prCounts = await counts(db, organizationId, [id]);
  return toSummary(row, prCounts.get(id) ?? { open: 0, merged: 0, closed: 0 });
}

/** GET /repositories: newest first (UUIDv7 ids), with pull request counts by status. */
export async function listRepositories(prisma: PrismaClient, ctx: OrgContext, query: RepositoryListQuery): Promise<RepositoryListResponse> {
  const rows = await prisma.repository.findMany({
    where: { organizationId: ctx.organizationId, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
    include: repositoryInclude,
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = toPage(rows, query.limit);
  const prCounts = await counts(prisma, ctx.organizationId, page.items.map((r) => r.id));
  return { items: page.items.map((row) => toSummary(row, prCounts.get(row.id) ?? { open: 0, merged: 0, closed: 0 })), nextCursor: page.nextCursor };
}

const prListSelect = {
  id: true,
  repositoryId: true,
  number: true,
  title: true,
  branch: true,
  status: true,
  closedReason: true,
  phase: true,
  attempt: true,
  headSha: true,
  mergedSha: true,
  externalUrl: true,
  diffStats: true,
  createdAt: true,
  updatedAt: true,
  mergedAt: true,
  closedAt: true,
  gatePolicy: true,
  reviewedHeadSha: true,
  baseBranch: true,
  // F4: a pull request without a recorded base branch (opened before ADR 0019) is read as the repository's target.
  repository: { select: { targetBranch: true } },
  task: { select: { id: true, title: true, assigneeRole: true, status: true, delegationKey: true } },
} as const;

type PrListRow = Awaited<ReturnType<PrismaClient['pullRequest']['findFirstOrThrow']>> & {
  task: PullRequestSummary['task'];
  repository: { targetBranch: string };
};

function parseDiffStats(value: unknown): DiffStat[] {
  const parsed = diffStatsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

function toPullRequestSummary(row: Pick<PrListRow, keyof typeof prListSelect>, checks: PullRequestSummary['checks']): PullRequestSummary {
  return {
    id: row.id,
    repositoryId: row.repositoryId,
    number: row.number,
    title: row.title,
    branch: row.branch,
    status: row.status,
    closedReason: row.closedReason as PullRequestClosedReason | null,
    mergeState: mergeStateOf(row),
    task: row.task,
    attempt: row.attempt,
    headSha: row.headSha,
    mergedSha: row.mergedSha,
    externalUrl: row.externalUrl,
    checks,
    changedFiles: parseDiffStats(row.diffStats).length,
    baseBranch: row.baseBranch ?? row.repository.targetBranch,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
    mergedAt: row.mergedAt?.toISOString() ?? null,
    closedAt: row.closedAt?.toISOString() ?? null,
  };
}

/** GET /repositories/:id: the repository, a page of its pull requests (newest first) and their branches. */
export async function getRepository(prisma: PrismaClient, ctx: OrgContext, id: string, query: RepositoryDetailQuery): Promise<RepositoryDetail> {
  const row = await prisma.repository.findFirst({ where: { id, organizationId: ctx.organizationId }, include: repositoryInclude });
  if (!row) throw notFound('Repository');
  const prs = await prisma.pullRequest.findMany({
    where: { organizationId: ctx.organizationId, repositoryId: id, ...(query.cursor ? { id: { lt: query.cursor } } : {}) },
    select: prListSelect,
    orderBy: { id: 'desc' },
    take: query.limit + 1,
  });
  const page = toPage(prs, query.limit);
  const [prCounts, summaries, blocked] = await Promise.all([
    counts(prisma, ctx.organizationId, [id]),
    checkSummaries(prisma, ctx.organizationId, page.items),
    targetChangeBlockedReason(prisma, ctx.organizationId, row),
  ]);
  return {
    ...toSummary(row, prCounts.get(id) ?? { open: 0, merged: 0, closed: 0 }),
    targetChangeBlockedReason: blocked,
    branches: page.items.map((pr) => ({ name: pr.branch, pullRequestId: pr.id, pullRequestNumber: pr.number, status: pr.status, headSha: pr.headSha })),
    pullRequests: page.items.map((pr) => toPullRequestSummary(pr, summaries.get(pr.id) ?? summarizeChecks([], pr.status, summaryStepsFor(pr.gatePolicy)))),
    nextCursor: page.nextCursor,
  };
}

/** GET /pull-requests/:id: everything the pull request page shows. */
export async function getPullRequest(prisma: PrismaClient, ctx: OrgContext, id: string): Promise<PullRequestDetail> {
  const row = await prisma.pullRequest.findFirst({
    where: { id, organizationId: ctx.organizationId },
    select: {
      ...prListSelect,
      runId: true,
      taskId: true,
      phase: true,
      remediationRounds: true,
      baseSha: true,
      body: true,
      codeChange: true,
      repository: { select: { id: true, name: true, provider: true, origin: true, defaultBranch: true, targetBranch: true, externalUrl: true } },
      project: { select: { id: true, name: true, status: true } },
      run: { select: { agent: { select: { id: true, name: true, role: true } } } },
      checkRuns: {
        select: {
          id: true,
          step: true,
          status: true,
          headSha: true,
          durationMs: true,
          exitCode: true,
          summary: true,
          trigger: true,
          timeoutSeconds: true,
          stepLimitSeconds: true,
          logSizeBytes: true,
          logTruncated: true,
          createdAt: true,
        },
        orderBy: { id: 'asc' },
      },
    },
  });
  if (!row) throw notFound('Pull request');
  const [task, dependencies, others, artifact, reviews, gates, defects, reviewRuns, approvals] = await Promise.all([
    prisma.task.findUniqueOrThrow({ where: { id: row.task.id }, select: { maxAttempts: true, traceIds: true, acceptanceCriteria: true } }),
    prisma.taskDependency.findMany({
      where: { organizationId: ctx.organizationId, taskId: row.task.id },
      select: { dependsOn: { select: { id: true, title: true, status: true, assigneeRole: true } } },
      orderBy: { dependsOnTaskId: 'asc' },
    }),
    prisma.pullRequest.findMany({
      where: { organizationId: ctx.organizationId, taskId: row.task.id, id: { not: row.id } },
      select: { id: true, number: true, status: true, attempt: true },
      orderBy: { id: 'desc' },
    }),
    row.status === 'merged'
      ? prisma.artifact.findFirst({ where: { organizationId: ctx.organizationId, taskId: row.task.id, kind: 'code_change' }, orderBy: { version: 'desc' }, select: { id: true, version: true } })
      : Promise.resolve(null),
    // Phase 5 (REQ-61).
    prisma.pullRequestReview.findMany({
      where: { organizationId: ctx.organizationId, pullRequestId: row.id },
      orderBy: { id: 'asc' },
      select: {
        id: true,
        pullRequestId: true,
        kind: true,
        round: true,
        headSha: true,
        verdict: true,
        counts: true,
        summary: true,
        skipReason: true,
        runId: true,
        documentKey: true,
        createdAt: true,
        run: { select: { agent: { select: { id: true, name: true } } } },
      },
    }),
    pullRequestGates(prisma, ctx.organizationId, [{ ...row, repositoryId: row.repositoryId, taskId: row.taskId }]),
    prisma.defect.groupBy({ by: ['blocking', 'severity'], where: { organizationId: ctx.organizationId, pullRequestId: row.id, status: 'open' }, _count: { _all: true } }),
    prisma.agentRun.findMany({ where: { organizationId: ctx.organizationId, parentRunId: row.runId }, select: { id: true } }),
    prisma.approval.findMany({
      where: { organizationId: ctx.organizationId, kind: 'quality_gate', subjectId: row.taskId, status: { in: ['pending', 'approved'] } },
      orderBy: { id: 'desc' },
      select: { id: true, status: true, payload: true, decidedAt: true, decidedBy: { select: { id: true, name: true } } },
    }),
  ]);
  // Cost of this attempt by run purpose: one grouped query over the coding run and its review runs.
  const costs = await prisma.costRecord.groupBy({
    by: ['runId'],
    where: { organizationId: ctx.organizationId, runId: { in: [row.runId, ...reviewRuns.map((r) => r.id)] } },
    _sum: { costUsd: true },
  });
  const coding = costs.find((c) => c.runId === row.runId)?._sum.costUsd ?? new Prisma.Decimal(0);
  const reviewCost = costs.filter((c) => c.runId !== row.runId).reduce((sum, c) => sum.plus(c._sum.costUsd ?? 0), new Prisma.Decimal(0));
  const gate = gates.get(row.id);
  const ofThisPr = (payload: unknown) => (payload as { pullRequest?: { id?: unknown } } | null)?.pullRequest?.id === row.id;
  const pendingGate = approvals.find((a) => a.status === 'pending' && ofThisPr(a.payload));
  const acceptedGate = approvals.find((a) => a.status === 'approved' && ofThisPr(a.payload));
  const bySeverity = (blockingOnly: boolean) =>
    Object.fromEntries(
      SEVERITIES.map((severity) => [severity, defects.filter((d) => d.severity === severity && (!blockingOnly || d.blocking)).reduce((sum, d) => sum + d._count._all, 0)]),
    ) as Record<(typeof SEVERITIES)[number], number>;
  // The test plan the task's run was given (its qa-test-plan dependency's latest artifact, REQ-12); none before Phase 5.
  const testPlan =
    dependencies.length === 0
      ? null
      : await prisma.artifact.findFirst({
          where: { organizationId: ctx.organizationId, kind: 'test_plan', taskId: { in: dependencies.map((d) => d.dependsOn.id) } },
          orderBy: { id: 'desc' },
          select: { id: true },
        });
  const codeChange = engineerCodeChangeOutputSchema.safeParse(row.codeChange);
  const fallback: EngineerCodeChangeOutput = { summary: '', approach: '', testsAdded: [], followUps: [] };
  const reviewed = row.reviewedHeadSha ?? row.headSha;
  const checks = summarizeChecks(
    row.checkRuns.filter((c) => c.headSha === row.headSha || ((c.step === 'audit' || c.step === 'secrets') && c.headSha === reviewed)),
    row.status,
    summaryStepsFor(row.gatePolicy),
  );
  return {
    ...toPullRequestSummary(row, checks),
    repository: row.repository,
    // REQ-40: recorded at open; older rows were backfilled, the target branch covers the rest.
    baseBranch: row.baseBranch ?? row.repository.targetBranch,
    project: row.project,
    runId: row.runId,
    maxAttempts: task.maxAttempts ?? TASK_MAX_ATTEMPTS,
    traceIds: task.traceIds,
    agent: row.run.agent,
    dependencies: dependencies.map((d) => d.dependsOn),
    otherAttempts: others,
    codeChangeArtifactId: artifact?.id ?? null,
    codeChangeArtifactVersion: artifact?.version ?? null,
    // The configured limit, never the shortened time a step got near the run deadline (CR-8).
    stepTimeoutSeconds: row.checkRuns.filter((c) => c.stepLimitSeconds !== null).at(-1)?.stepLimitSeconds ?? null,
    baseSha: row.baseSha,
    body: row.body,
    codeChange: codeChange.success ? codeChange.data : fallback,
    diffStats: parseDiffStats(row.diffStats),
    checkRuns: row.checkRuns.map((c) => ({
      id: c.id,
      step: c.step,
      status: c.status,
      headSha: c.headSha,
      durationMs: c.durationMs,
      exitCode: c.exitCode,
      summary: c.summary,
      trigger: c.trigger as PullRequestDetail['checkRuns'][number]['trigger'],
      timeoutSeconds: c.timeoutSeconds,
      stepLimitSeconds: c.stepLimitSeconds,
      logSizeBytes: c.logSizeBytes,
      logTruncated: c.logTruncated,
      createdAt: c.createdAt.toISOString(),
    })),
    prePhase5: gate?.policy === null || gate === undefined,
    gates: gate?.derived?.gates ?? [],
    mergeReady: gate?.derived?.mergeReady ?? false,
    reviews: reviews.map((r) => ({
      id: r.id,
      pullRequestId: r.pullRequestId,
      kind: r.kind,
      round: r.round,
      headSha: r.headSha,
      verdict: r.verdict,
      counts: r.counts as { critical: number; high: number; medium: number; low: number },
      summary: r.summary,
      skipReason: r.skipReason,
      runId: r.runId,
      agent: r.run?.agent ?? null,
      hasDocument: r.documentKey !== null,
      createdAt: r.createdAt.toISOString(),
    })),
    defectCounts: {
      open: defects.reduce((sum, d) => sum + d._count._all, 0),
      blockingOpen: defects.filter((d) => d.blocking).reduce((sum, d) => sum + d._count._all, 0),
      openBySeverity: bySeverity(false),
      blockingOpenBySeverity: bySeverity(true),
    },
    gatePolicy: gate?.policy ?? null,
    remediationRounds: row.remediationRounds,
    reviewedHeadSha: row.reviewedHeadSha,
    cost: { codingUsd: formatUsd(coding), reviewUsd: formatUsd(reviewCost) },
    pendingApprovalId: pendingGate?.id ?? null,
    acceptedGate: acceptedGate
      ? {
          approvalId: acceptedGate.id,
          by: acceptedGate.decidedBy,
          at: (acceptedGate.decidedAt ?? new Date(0)).toISOString(),
          defectCount: (acceptedGate.payload as { blockingDefectCount?: number }).blockingDefectCount ?? 0,
        }
      : null,
    acceptanceCriteria: task.acceptanceCriteria,
    testPlanArtifactId: testPlan?.id ?? null,
  };
}

/**
 * GET /check-runs/:id/log: the capped log bytes, verified against the recorded sha256 (a missing or tampered object
 * is never served: 500 ARTIFACT_UNAVAILABLE).
 */
export async function getCheckRunLog(
  prisma: PrismaClient,
  store: ArtifactReader,
  log: FastifyBaseLogger,
  ctx: OrgContext,
  id: string,
): Promise<{ bytes: Buffer; filename: string }> {
  const row = await prisma.checkRun.findFirst({
    where: { id, organizationId: ctx.organizationId },
    select: {
      id: true,
      step: true,
      logKey: true,
      logSha256: true,
      logSizeBytes: true,
      pullRequest: { select: { number: true } },
      // Phase 6 (REQ-109): release check runs have a release instead of a pull request.
      release: { select: { version: true, candidate: true } },
    },
  });
  if (!row) throw notFound('Check run');
  try {
    const bytes = await store.get(row.logKey, row.logSha256, { expectedSize: row.logSizeBytes });
    const step = row.step as CheckStep;
    const filename = row.pullRequest
      ? checkLogFilename({ pullRequestNumber: row.pullRequest.number, step, checkRunId: row.id })
      : releaseCheckLogFilename({ version: row.release?.version ?? '0.0.0', candidate: row.release?.candidate ?? 1, step, checkRunId: row.id });
    return { bytes, filename };
  } catch (error) {
    log.error({ checkRunId: row.id, organizationId: ctx.organizationId, code: error instanceof ArtifactStoreError ? error.code : 'unknown' }, 'Check log unavailable');
    throw new AppError(500, 'ARTIFACT_UNAVAILABLE', 'This log cannot be shown: its stored content is missing or failed its integrity check.');
  }
}
