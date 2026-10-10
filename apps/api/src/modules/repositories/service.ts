import { type ArtifactReader, ArtifactStoreError } from '@aico/artifact-store';
import type { PrismaClient } from '@aico/database';
import {
  type CheckStep,
  checkLogFilename,
  type DiffStat,
  diffStatsSchema,
  type EngineerCodeChangeOutput,
  engineerCodeChangeOutputSchema,
  type PullRequestClosedReason,
  type PullRequestDetail,
  type PullRequestSummary,
  type RepositoryDetail,
  type RepositoryDetailQuery,
  type RepositoryListQuery,
  type RepositoryListResponse,
  type RepositorySummary,
  type RunFailureDetail,
  summarizeChecks,
  TASK_MAX_ATTEMPTS,
} from '@aico/shared';
import type { FastifyBaseLogger } from 'fastify';
import { AppError, notFound } from '../../lib/errors.ts';
import { toPage } from '../../lib/pagination.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { checkSummaries, mergeStateOf } from './pull-requests.ts';

/**
 * Repositories, pull requests and check logs (Phase 4): read-only, organization-scoped, from the database and the
 * artifact store only. The worker alone runs git and writes these rows (dependency rule).
 */

const repositoryInclude = { project: { select: { id: true, name: true, status: true } } } as const;

async function counts(prisma: PrismaClient, organizationId: string, repositoryIds: string[]) {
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

type RepositoryRow = Awaited<ReturnType<PrismaClient['repository']['findFirstOrThrow']>> & { project: { id: string; name: string; status: RepositorySummary['project']['status'] } };

function toSummary(row: RepositoryRow, prCounts: { open: number; merged: number; closed: number }): RepositorySummary {
  return {
    id: row.id,
    project: row.project,
    provider: row.provider,
    name: row.name,
    defaultBranch: row.defaultBranch,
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
  task: { select: { id: true, title: true, assigneeRole: true, status: true, delegationKey: true } },
} as const;

type PrListRow = Awaited<ReturnType<PrismaClient['pullRequest']['findFirstOrThrow']>> & {
  task: PullRequestSummary['task'];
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
  const [prCounts, summaries] = await Promise.all([counts(prisma, ctx.organizationId, [id]), checkSummaries(prisma, ctx.organizationId, page.items)]);
  return {
    ...toSummary(row, prCounts.get(id) ?? { open: 0, merged: 0, closed: 0 }),
    branches: page.items.map((pr) => ({ name: pr.branch, pullRequestId: pr.id, pullRequestNumber: pr.number, status: pr.status, headSha: pr.headSha })),
    pullRequests: page.items.map((pr) => toPullRequestSummary(pr, summaries.get(pr.id) ?? summarizeChecks([], pr.status))),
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
      baseSha: true,
      body: true,
      codeChange: true,
      repository: { select: { id: true, name: true, provider: true, defaultBranch: true, externalUrl: true } },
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
  const [task, dependencies, others, artifact] = await Promise.all([
    prisma.task.findUniqueOrThrow({ where: { id: row.task.id }, select: { maxAttempts: true, traceIds: true } }),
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
  ]);
  const codeChange = engineerCodeChangeOutputSchema.safeParse(row.codeChange);
  const fallback: EngineerCodeChangeOutput = { summary: '', approach: '', testsAdded: [], followUps: [] };
  const checks = summarizeChecks(row.checkRuns.filter((c) => c.headSha === row.headSha), row.status);
  return {
    ...toPullRequestSummary(row, checks),
    repository: row.repository,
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
    stepTimeoutSeconds: row.checkRuns.at(-1)?.stepLimitSeconds ?? null,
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
    select: { id: true, step: true, logKey: true, logSha256: true, logSizeBytes: true, pullRequest: { select: { number: true } } },
  });
  if (!row) throw notFound('Check run');
  try {
    const bytes = await store.get(row.logKey, row.logSha256, { expectedSize: row.logSizeBytes });
    return { bytes, filename: checkLogFilename({ pullRequestNumber: row.pullRequest.number, step: row.step as CheckStep, checkRunId: row.id }) };
  } catch (error) {
    log.error({ checkRunId: row.id, organizationId: ctx.organizationId, code: error instanceof ArtifactStoreError ? error.code : 'unknown' }, 'Check log unavailable');
    throw new AppError(500, 'ARTIFACT_UNAVAILABLE', 'This log cannot be shown: its stored content is missing or failed its integrity check.');
  }
}
