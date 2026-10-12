import type { Prisma, PrismaClient } from '@aico/database';
import {
  type CheckRunStatus,
  type CheckStep,
  deriveGate,
  type DerivedGate,
  type DiffStat,
  diffStatsSchema,
  isDocumentationPath,
  qualityPolicySchema,
  type QualityPolicyDto,
  type ReviewKind,
  type ReviewSkipReason,
  type ReviewVerdict,
  type TaskGateState,
} from '@aico/shared';

/**
 * The quality gate of pull requests, derived from their rows (Phase 5, REQ-28, REQ-61): never stored as a status. The
 * API computes it with the shared `deriveGate`, exactly as the worker's merge guard does. Bounded: a fixed number of
 * queries for any list of pull requests.
 */

type Db = PrismaClient | Prisma.TransactionClient;

export interface GatePullRequest {
  id: string;
  taskId: string;
  repositoryId: string;
  headSha: string;
  reviewedHeadSha: string | null;
  gatePolicy: Prisma.JsonValue;
  diffStats: Prisma.JsonValue;
  status: 'open' | 'merged' | 'closed';
  phase: string | null;
}

export interface PullRequestGate {
  policy: QualityPolicyDto | null;
  derived: DerivedGate | null;
  gateState: TaskGateState;
  openDefectCount: number;
}

function parseDiffStats(value: unknown): DiffStat[] {
  const parsed = diffStatsSchema.safeParse(value);
  return parsed.success ? parsed.data : [];
}

export async function pullRequestGates(db: Db, organizationId: string, prs: readonly GatePullRequest[]): Promise<Map<string, PullRequestGate>> {
  const result = new Map<string, PullRequestGate>();
  if (prs.length === 0) return result;
  const ids = prs.map((pr) => pr.id);
  const phase5 = prs.filter((pr) => qualityPolicySchema.safeParse(pr.gatePolicy).success);
  const phase5Ids = phase5.map((pr) => pr.id);
  const sequential = !('$transaction' in db);
  const reads = [
    () =>
      phase5Ids.length === 0
        ? Promise.resolve([])
        : db.checkRun.findMany({
            where: { organizationId, pullRequestId: { in: phase5Ids } },
            select: { id: true, pullRequestId: true, step: true, status: true, headSha: true, durationMs: true, createdAt: true },
          }),
    () =>
      phase5Ids.length === 0
        ? Promise.resolve([])
        : db.pullRequestReview.findMany({
            where: { organizationId, pullRequestId: { in: phase5Ids } },
            select: { id: true, pullRequestId: true, kind: true, round: true, headSha: true, verdict: true, skipReason: true, createdAt: true },
          }),
    () =>
      db.defect.groupBy({
        by: ['pullRequestId', 'blocking', 'source'],
        where: { organizationId, pullRequestId: { in: ids }, status: 'open' },
        _count: { _all: true },
      }),
    () =>
      db.repository.findMany({ where: { organizationId, id: { in: [...new Set(prs.map((p) => p.repositoryId))] } }, select: { id: true, origin: true, templateVersion: true, checkCapabilities: true } }),
    () =>
      phase5.length === 0
        ? Promise.resolve([])
        : db.approval.findMany({
            where: { organizationId, kind: 'quality_gate', status: 'approved', subjectId: { in: [...new Set(phase5.map((p) => p.taskId))] } },
            select: { payload: true },
          }),
  ] as const;
  const values: unknown[] = [];
  if (sequential) for (const read of reads) values.push(await read());
  else values.push(...(await Promise.all(reads.map((read) => read()))));
  const [checkRuns, reviews, defectGroups, repositories, approvals] = values as [
    { id: string; pullRequestId: string; step: CheckStep; status: CheckRunStatus; headSha: string; durationMs: number; createdAt: Date }[],
    { id: string; pullRequestId: string; kind: ReviewKind; round: number; headSha: string; verdict: ReviewVerdict; skipReason: ReviewSkipReason | null; createdAt: Date }[],
    { pullRequestId: string | null; blocking: boolean; source: string; _count: { _all: number } }[],
    { id: string; origin: 'created' | 'linked'; templateVersion: number | null; checkCapabilities: Prisma.JsonValue }[],
    { payload: Prisma.JsonValue }[],
  ];
  const template = new Map(repositories.map((r) => [r.id, r]));
  const approvedHead = new Map<string, string>();
  for (const approval of approvals) {
    const named = (approval.payload as { pullRequest?: { id?: unknown; headSha?: unknown } } | null)?.pullRequest;
    if (typeof named?.id === 'string' && typeof named.headSha === 'string') approvedHead.set(named.id, named.headSha);
  }
  for (const pr of prs) {
    const groups = defectGroups.filter((g) => g.pullRequestId === pr.id);
    const openDefectCount = groups.reduce((sum, g) => sum + g._count._all, 0);
    const policy = qualityPolicySchema.safeParse(pr.gatePolicy);
    if (!policy.success) {
      result.set(pr.id, { policy: null, derived: null, gateState: 'not_applicable', openDefectCount });
      continue;
    }
    const diffStats = parseDiffStats(pr.diffStats);
    const derived = deriveGate({
      policy: policy.data,
      // ADR 0020 (REQ-31): a linked repository's lint follows its scripts; a created one's its template version.
      ...gateRepository(template.get(pr.repositoryId)),
      headSha: pr.headSha,
      reviewedHeadSha: pr.reviewedHeadSha,
      checkRuns: checkRuns.filter((c) => c.pullRequestId === pr.id),
      reviews: reviews.filter((r) => r.pullRequestId === pr.id),
      blockingOpenCount: groups.filter((g) => g.blocking && g.source !== 'audit').reduce((sum, g) => sum + g._count._all, 0),
      approvedQualityGateHeadSha: approvedHead.get(pr.id) ?? null,
      docsOnly: diffStats.length > 0 && diffStats.every((d) => isDocumentationPath(d.path)),
    });
    const failed = derived.gates.some((g) => g.required && (g.status === 'failed' || g.status === 'timed_out' || g.status === 'error' || g.status === 'changes_requested'));
    const gateState: TaskGateState =
      pr.status === 'merged'
        ? 'passed'
        : pr.status === 'closed'
          ? 'failed'
          : pr.phase === 'awaiting_decision'
            ? 'awaiting_decision'
            : derived.mergeReady
              ? 'passed'
              : failed
                ? 'failed'
                : 'pending';
    result.set(pr.id, { policy: policy.data, derived, gateState, openDefectCount });
  }
  return result;
}

/** The repository facts deriveGate needs (ADR 0020): template version (null for linked) and detected capabilities. */
function gateRepository(row: { origin: 'created' | 'linked'; templateVersion: number | null; checkCapabilities: Prisma.JsonValue } | undefined): {
  templateVersion: number | null;
  checkCapabilities: { lint: boolean } | null;
} {
  if (!row) return { templateVersion: 1, checkCapabilities: null };
  const capabilities = row.checkCapabilities;
  const lint = typeof capabilities === 'object' && capabilities !== null && !Array.isArray(capabilities) && capabilities.lint === true;
  return { templateVersion: row.origin === 'linked' ? null : (row.templateVersion ?? 1), checkCapabilities: { lint } };
}
