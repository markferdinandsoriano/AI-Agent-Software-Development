import type { Prisma } from '@aico/database';
import {
  DEFAULT_RELEASE_POLICY,
  environmentUrl,
  hasAtLeastRole,
  type MemberRole,
  nextWindowStart,
  PRODUCTION_RELEASE_MAX_LISTED_DEFECTS,
  type ProductionReleasePayload,
  type ReleasePolicy,
  releasePolicySchema,
  SEVERITIES,
} from '@aico/shared';

/**
 * Phase 6 database rules shared by the worker (release pipeline, deployment lane) and `@aico/orchestration/control`
 * (the API's transactions). Imports only the database and the shared contract (control-boundary.test.ts).
 */

type Tx = Prisma.TransactionClient;

export const RELEASE_DEFECT_SOURCES = ['release_security_review', 'release_qa_verification', 'smoke'] as const;
/** Statuses that end a release cycle: the next candidate starts a new one (fixRound 0, A-3). */
const CYCLE_ENDING = new Set(['build_failed', 'verification_failed', 'rejected', 'released']);

export async function readReleasePolicyOf(tx: Tx, organizationId: string): Promise<ReleasePolicy> {
  const organization = await tx.organization.findUniqueOrThrow({ where: { id: organizationId }, select: { releasePolicy: true } });
  return (releasePolicySchema.safeParse(organization.releasePolicy).data as ReleasePolicy | undefined) ?? DEFAULT_RELEASE_POLICY;
}

/**
 * The candidates of the release task's current cycle, newest first (A-3, A-6): from the newest back to (not including)
 * the newest candidate that ended a cycle (build_failed, verification_failed, rejected, released). With `includeEnded`,
 * a newest candidate that itself ended the cycle is the cycle (its defects are its own).
 */
export async function cycleReleases(tx: Tx, taskId: string): Promise<{ id: string; status: string; phase: string | null; fixRound: number; candidate: number; version: string; commitSha: string }[]> {
  const rows = await tx.release.findMany({
    where: { taskId },
    orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
    select: { id: true, status: true, phase: true, fixRound: true, candidate: true, version: true, commitSha: true },
    take: 50,
  });
  const cycle: typeof rows = [];
  for (const row of rows) {
    if (CYCLE_ENDING.has(row.status)) {
      if (cycle.length === 0) cycle.push(row);
      break;
    }
    cycle.push(row);
  }
  return cycle;
}

/** Environments counted toward WORKER_MAX_RUNNING_ENVIRONMENTS (host-wide, every organization, A-36). */
export async function countDesiredRunning(tx: Tx, exceptEnvironmentId?: string): Promise<number> {
  return tx.environment.count({ where: { desiredState: 'running', ...(exceptEnvironmentId ? { id: { not: exceptEnvironmentId } } : {}) } });
}

/** One organization's environments desired running (S6-3: WORKER_MAX_ENVIRONMENTS_PER_ORG). */
export async function countOrganizationDesiredRunning(tx: Tx, organizationId: string, exceptEnvironmentId?: string): Promise<number> {
  return tx.environment.count({ where: { organizationId, desiredState: 'running', ...(exceptEnvironmentId ? { id: { not: exceptEnvironmentId } } : {}) } });
}

/** The environment limits (worker and API must match): the host's and each organization's (S6-3; default the host's). */
export interface EnvironmentLimits {
  maxRunningEnvironments: number;
  maxEnvironmentsPerOrganization?: number;
}

/**
 * Which limit keeps an environment from starting (REQ-88, S6-3): `host` (WORKER_MAX_RUNNING_ENVIRONMENTS environments of
 * every organization desired running), `organization` (its organization's WORKER_MAX_ENVIRONMENTS_PER_ORG), or null. An
 * environment already desired running holds its slot.
 */
export async function environmentCapacityBlock(tx: Tx, environmentId: string, limits: EnvironmentLimits): Promise<'host' | 'organization' | null> {
  const env = await tx.environment.findUniqueOrThrow({ where: { id: environmentId }, select: { desiredState: true, organizationId: true } });
  if (env.desiredState === 'running') return null;
  if ((await countDesiredRunning(tx, environmentId)) >= limits.maxRunningEnvironments) return 'host';
  const perOrganization = limits.maxEnvironmentsPerOrganization ?? limits.maxRunningEnvironments;
  if ((await countOrganizationDesiredRunning(tx, env.organizationId, environmentId)) >= perOrganization) return 'organization';
  return null;
}

/**
 * Reserves a running slot for an environment (REQ-88, S6-3): under a transaction advisory lock so concurrent reservations
 * are exact. True when it is already desired running or both the host and its organization had a slot (it is then
 * desired running).
 */
export async function reserveEnvironmentSlot(tx: Tx, environmentId: string, limits: EnvironmentLimits | number): Promise<boolean> {
  await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext('aico_env_capacity'))`;
  const resolved = typeof limits === 'number' ? { maxRunningEnvironments: limits } : limits;
  const env = await tx.environment.findUniqueOrThrow({ where: { id: environmentId }, select: { desiredState: true } });
  if (env.desiredState === 'running') return true;
  if ((await environmentCapacityBlock(tx, environmentId, resolved)) !== null) return false;
  await tx.environment.update({ where: { id: environmentId }, data: { desiredState: 'running' } });
  return true;
}

/** Gives a reservation back when nothing runs there (a pipeline or a request that never deployed). */
export async function releaseEnvironmentSlot(tx: Tx, environmentId: string): Promise<void> {
  await tx.environment.updateMany({ where: { id: environmentId, desiredState: 'running', status: { in: ['empty', 'stopped', 'failed'] } }, data: { desiredState: 'stopped' } });
}

export interface ReleaseScope {
  /** Open blocking release defects of the cycle plus open blocking audit advisories of this release's audit. */
  openBlockingIds: string[];
  /**
   * Accepted or won't-fix defects of changelog tasks and accepted advisories still present (A-27), plus high and critical
   * release defects a release reviewer reported fixed (S6-11).
   */
  otherRiskCount: number;
  defectsInScope: ProductionReleasePayload['defectsInScope'];
  defectsInScopeCount: number;
  changelogTaskIds: string[];
}

/** The production approval scope of a release (REQ-65, A-27): what was accepted, and what is still open, in it. */
export async function releaseScope(tx: Tx, releaseId: string): Promise<ReleaseScope> {
  const release = await tx.release.findUniqueOrThrow({
    where: { id: releaseId },
    select: { id: true, taskId: true, repositoryId: true, organizationId: true, changelog: true, auditFingerprints: true },
  });
  const entries = ((release.changelog as { entries?: { taskId?: unknown }[] } | null)?.entries ?? []).flatMap((e) => (typeof e.taskId === 'string' ? [e.taskId] : []));
  const fingerprints = Array.isArray(release.auditFingerprints) ? (release.auditFingerprints as unknown[]).filter((f): f is string => typeof f === 'string') : [];
  const cycle = (await cycleReleases(tx, release.taskId)).map((r) => r.id);
  const cycleIds = cycle.includes(release.id) ? cycle : [release.id, ...cycle];
  const select = { id: true, source: true, severity: true, title: true, status: true, blocking: true, releaseId: true } as const;
  const releaseOpen = await tx.defect.findMany({ where: { organizationId: release.organizationId, releaseId: { in: cycleIds }, status: 'open', blocking: true }, select });
  const auditOpen =
    fingerprints.length === 0
      ? []
      : await tx.defect.findMany({ where: { repositoryId: release.repositoryId, source: 'audit', status: 'open', blocking: true, fingerprint: { in: fingerprints } }, select });
  const accepted = await tx.defect.findMany({
    where: {
      organizationId: release.organizationId,
      status: { in: ['accepted', 'wont_fix'] },
      OR: [
        ...(entries.length > 0 ? [{ taskId: { in: entries }, source: { notIn: ['audit' as const] } }] : []),
        ...(fingerprints.length > 0 ? [{ repositoryId: release.repositoryId, source: 'audit' as const, fingerprint: { in: fingerprints } }] : []),
        { releaseId: { in: cycleIds } },
      ],
    },
    select,
  });
  // S6-11: a high or critical release defect that a release reviewer (a model) reported fixed is risk until a person
  // looks: its fix was never confirmed by a probe or a test the platform ran. Smoke defects fixed by a passing smoke run
  // are not counted.
  const reviewerFixed = await tx.defect.findMany({
    where: { organizationId: release.organizationId, releaseId: { in: cycleIds }, status: 'fixed', severity: { in: ['critical', 'high'] }, source: { in: ['release_security_review', 'release_qa_verification'] } },
    select,
  });
  const risk = [...accepted, ...reviewerFixed];
  const all = [...releaseOpen, ...auditOpen, ...risk.filter((d) => !releaseOpen.some((o) => o.id === d.id))];
  const sorted = all.sort((a, b) => Number(b.status === 'open') - Number(a.status === 'open') || SEVERITIES.indexOf(a.severity) - SEVERITIES.indexOf(b.severity));
  return {
    openBlockingIds: [...releaseOpen, ...auditOpen].map((d) => d.id),
    otherRiskCount: risk.length,
    defectsInScope: sorted.slice(0, PRODUCTION_RELEASE_MAX_LISTED_DEFECTS).map((d) => ({
      defectId: d.id,
      source: d.source,
      severity: d.severity,
      title: d.title,
      status: d.status,
      blocking: d.blocking,
      release: d.releaseId !== null,
    })),
    defectsInScopeCount: sorted.length,
    changelogTaskIds: entries,
  };
}

export type ProductionDecisionBlock = 'approver_role' | 'accepted_risk_in_scope' | 'requested_deployment';

/** The changelog task ids of a release (A-27): what separation of duties looks at. */
function changelogTaskIdsOf(changelog: unknown): string[] {
  return ((changelog as { entries?: { taskId?: unknown }[] } | null)?.entries ?? []).flatMap((e) => (typeof e.taskId === 'string' ? [e.taskId] : []));
}

/** The stricter of two approver roles (S6-8): OWNER when either says OWNER. */
export function stricterApproverRole(a: 'ADMIN' | 'OWNER', b: 'ADMIN' | 'OWNER'): 'ADMIN' | 'OWNER' {
  return a === 'OWNER' || b === 'OWNER' ? 'OWNER' : 'ADMIN';
}

/**
 * Why `userId` may not decide each production release (REQ-67, A-12, A-13), or null when it may, for a page of payloads
 * at once (F2): the live policy is read once, the releases' changelogs in one query, and the decider's resolved defects
 * and approved quality gates in one query each, whatever the number of approvals.
 * - `approver_role`: below the stricter of the payload's approver role and the live policy's (S6-8);
 * - with separation of duties on in both the payload's policy and the live one: `requested_deployment` (asked for this
 *   manual deployment) or `accepted_risk_in_scope` (resolved a listed defect or a defect of a changelog task, or approved
 *   a quality gate of a changelog task).
 * `forReject` checks the role only.
 */
export async function productionDecisionBlocks(
  tx: Tx,
  input: { organizationId: string; userId: string; role: MemberRole; payloads: readonly ProductionReleasePayload[]; forReject?: boolean },
): Promise<(ProductionDecisionBlock | null)[]> {
  if (input.payloads.length === 0) return [];
  const live = await readReleasePolicyOf(tx, input.organizationId);
  const result: (ProductionDecisionBlock | null)[] = input.payloads.map((payload) => (hasAtLeastRole(input.role, stricterApproverRole(payload.policy.approverRole, live.approverRole)) ? null : 'approver_role'));
  if (input.forReject || !live.separationOfDuties) return result;
  const checked = input.payloads.flatMap((payload, i) => (result[i] === null && payload.policy.separationOfDuties ? [{ payload, i }] : []));
  if (checked.length === 0) return result;
  const releases = await tx.release.findMany({
    where: { organizationId: input.organizationId, id: { in: [...new Set(checked.map((c) => c.payload.releaseId))] } },
    select: { id: true, changelog: true },
  });
  const changelogOf = new Map(releases.map((r) => [r.id, changelogTaskIdsOf(r.changelog)]));
  const listedIds = [...new Set(checked.flatMap((c) => c.payload.defectsInScope.map((d) => d.defectId)))];
  const taskIds = [...new Set(checked.flatMap((c) => changelogOf.get(c.payload.releaseId) ?? []))];
  // One transaction client: its queries run one after another.
  const resolved =
    listedIds.length + taskIds.length === 0
      ? []
      : await tx.defect.findMany({
          where: {
            organizationId: input.organizationId,
            status: { in: ['accepted', 'wont_fix'] },
            resolvedById: input.userId,
            OR: [...(listedIds.length > 0 ? [{ id: { in: listedIds } }] : []), ...(taskIds.length > 0 ? [{ taskId: { in: taskIds } }] : [])],
          },
          select: { id: true, taskId: true },
        });
  const gates =
    taskIds.length === 0
      ? []
      : await tx.approval.findMany({
          where: { organizationId: input.organizationId, kind: 'quality_gate', status: 'approved', subjectType: 'task', subjectId: { in: taskIds }, decidedById: input.userId },
          select: { subjectId: true },
        });
  const resolvedIds = new Set(resolved.map((d) => d.id));
  const resolvedTasks = new Set(resolved.flatMap((d) => (d.taskId ? [d.taskId] : [])));
  const gateTasks = new Set(gates.map((g) => g.subjectId));
  for (const { payload, i } of checked) {
    if (payload.requestedBy?.id === input.userId) {
      result[i] = 'requested_deployment';
      continue;
    }
    const tasks = changelogOf.get(payload.releaseId) ?? [];
    // Every accepted defect of the scope, not only the listed hundred.
    if (payload.defectsInScope.some((d) => resolvedIds.has(d.defectId)) || tasks.some((t) => gateTasks.has(t) || resolvedTasks.has(t))) result[i] = 'accepted_risk_in_scope';
  }
  return result;
}

/** One payload's decision block (the approve and reject paths); see productionDecisionBlocks. */
export async function productionDecisionBlock(
  tx: Tx,
  input: { organizationId: string; userId: string; role: MemberRole; payload: ProductionReleasePayload; forReject?: boolean },
): Promise<ProductionDecisionBlock | null> {
  const [block] = await productionDecisionBlocks(tx, { organizationId: input.organizationId, userId: input.userId, role: input.role, payloads: [input.payload], ...(input.forReject ? { forReject: true } : {}) });
  return block ?? null;
}

/**
 * REQ-14: after a freeze or window change, every production-waiting job of the organization is due now (they re-check at
 * claim): release jobs whose latest candidate waits for a window, and deploy jobs of waiting deployments.
 */
export async function makeWaitingProductionJobsDue(tx: Tx, organizationId: string): Promise<number> {
  const releaseJobs = await tx.$executeRaw`
    UPDATE "Job" j SET "runAfter" = now(), "updatedAt" = now()
    FROM "Task" t
    WHERE j."organizationId" = ${organizationId}::uuid AND j.status = 'queued' AND j.kind = 'run_task'
      AND t.id = (j.payload->>'taskId')::uuid AND t.kind = 'release'
      AND EXISTS (SELECT 1 FROM "Release" r WHERE r."taskId" = t.id AND r.phase = 'waiting_for_window')`;
  const deployJobs = await tx.$executeRaw`
    UPDATE "Job" j SET "runAfter" = now(), "updatedAt" = now()
    FROM "Deployment" d
    WHERE j."organizationId" = ${organizationId}::uuid AND j.status = 'queued' AND j.kind = 'deploy'
      AND d.id = (j.payload->>'deploymentId')::uuid AND d.status = 'waiting'`;
  return releaseJobs + deployJobs;
}

/** The `production_release` payload (REQ-12), for the pipeline and for manual production deploys. */
export async function buildProductionPayload(
  tx: Tx,
  input: {
    releaseId: string;
    askedBecause: ProductionReleasePayload['askedBecause'];
    scope: ReleaseScope;
    report: { id: string; version: number } | null;
    deployment: { id: string; requestedBy: { id: string; name: string } } | null;
    policy: ProductionReleasePayload['policy'];
  },
): Promise<ProductionReleasePayload> {
  const release = await tx.release.findUniqueOrThrow({
    where: { id: input.releaseId },
    select: { id: true, projectId: true, version: true, candidate: true, tag: true, commitSha: true, imageId: true, status: true, verdict: true, project: { select: { name: true } }, repository: { select: { provider: true, targetBranch: true } } },
  });
  const staging = await tx.environment.findUnique({ where: { projectId_name: { projectId: release.projectId, name: 'staging' } }, select: { port: true } });
  const reviews = await tx.releaseReview.findMany({ where: { releaseId: release.id }, orderBy: { createdAt: 'desc' }, select: { kind: true, verdict: true } });
  const smoke = await tx.checkRun.findFirst({ where: { releaseId: release.id, step: 'smoke' }, orderBy: { createdAt: 'desc' }, select: { status: true } });
  const staged = await tx.deployment.findFirst({ where: { releaseId: release.id, action: 'deploy', environment: { name: 'staging' } }, orderBy: { createdAt: 'desc' }, select: { status: true, failureDetail: true } });
  return {
    releaseId: release.id,
    version: release.version,
    candidate: release.candidate,
    tag: release.tag,
    commitSha: release.commitSha,
    imageId: release.imageId ?? `sha256:${'0'.repeat(64)}`,
    projectName: release.project.name,
    repositoryProvider: release.repository.provider,
    // ADR 0020: the branch the release was cut from (the repository's target branch).
    targetBranch: release.repository.targetBranch,
    trigger: input.deployment ? 'manual' : 'release_pipeline',
    deploymentId: input.deployment?.id ?? null,
    requestedBy: input.deployment?.requestedBy ?? null,
    verdict: release.verdict === 'risk' ? 'risk' : 'passed',
    policy: input.policy,
    askedBecause: input.askedBecause,
    verification: {
      health: !staged ? 'not_run' : staged.status === 'failed' && staged.failureDetail === 'health_failed' ? 'failed' : 'passed',
      probes: !staged || staged.failureDetail === 'health_failed' ? 'not_run' : staged.status === 'failed' && staged.failureDetail === 'probes_failed' ? 'failed' : 'passed',
      smoke: !smoke ? 'not_run' : smoke.status === 'passed' ? 'passed' : smoke.status === 'skipped' ? 'skipped' : 'failed',
      securityReview: reviews.find((r) => r.kind === 'security_readiness')?.verdict ?? null,
      qaVerification: reviews.find((r) => r.kind === 'qa_verification')?.verdict ?? null,
    },
    defectsInScope: input.scope.defectsInScope,
    defectsInScopeCount: input.scope.defectsInScopeCount,
    openBlockingReleaseDefectIds: input.scope.openBlockingIds,
    stagingUrl: staging?.port ? environmentUrl(release.projectId, 'staging', staging.port) : null,
    reportId: input.report?.id ?? null,
    reportVersion: input.report?.version ?? null,
  };
}

/** Puts a deployment's job in line on the deployments queue (key `deploy:<id>`; reset on a later enqueue). */
export async function enqueueDeployJob(tx: Tx, input: { organizationId: string; projectId: string; deploymentId: string; queue: string; runAfter?: Date }): Promise<void> {
  const runAfter = input.runAfter ?? new Date();
  await tx.job.upsert({
    where: { idempotencyKey: `deploy:${input.deploymentId}` },
    create: { organizationId: input.organizationId, projectId: input.projectId, queue: input.queue, kind: 'deploy', payload: { deploymentId: input.deploymentId }, idempotencyKey: `deploy:${input.deploymentId}`, maxAttempts: 3, runAfter },
    update: { status: 'queued', runAfter, attempts: 0, leaseToken: null, leasedBy: null, leaseExpiresAt: null, lastError: null },
  });
}

/** When a production deploy may start under the live policy: now, after a freeze (null: re-checked later), or at the next window. */
export function productionGate(policy: ReleasePolicy, now: Date): { open: true } | { open: false; notBefore: Date | null; frozen: boolean } {
  if (policy.freeze.active) return { open: false, notBefore: null, frozen: true };
  const next = nextWindowStart(policy.windows, now);
  return next.getTime() === now.getTime() ? { open: true } : { open: false, notBefore: next, frozen: false };
}
