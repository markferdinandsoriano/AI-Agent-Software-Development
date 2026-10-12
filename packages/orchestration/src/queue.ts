import { Prisma, type PrismaClient } from '@aico/database';
import { type ModelProvider, type ProjectStatus, type RepositoryJobPayload, repositoryJobPayloadSchema } from '@aico/shared';
import { z } from 'zod';

/**
 * PostgreSQL job queue (ADR 0005). Claims use FOR UPDATE SKIP LOCKED so concurrent workers never lease the same
 * row; a lease is a random token plus an expiry renewed by heartbeat. Timestamps come from the database clock.
 */

export interface ClaimedJob {
  id: string;
  organizationId: string;
  queue: string;
  taskId: string;
  /** Claims so far, including this one. */
  attempts: number;
  maxAttempts: number;
  leaseToken: string;
}

const payloadSchema = z.object({ taskId: z.uuid() });

interface ClaimRow {
  id: string;
  organizationId: string;
  queue: string;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  leaseToken: string;
}

/** A claimable job's facts for the fair claim (ADR 0017). */
interface Candidate {
  id: string;
  projectId: string | null;
  organizationId: string;
  runAfter: Date;
  prank: bigint | number;
}

/** The project a job counts against: its project, or itself when it has none (none after the Phase 6 backfill). */
const projectKey = (job: { id: string; projectId: string | null }) => job.projectId ?? `job:${job.id}`;

/**
 * Chooses which due jobs to lease (pure; ADR 0017, REQ-87): each project's oldest due job before any project's second,
 * interleaving organizations, skipping projects at their organization's `maxConcurrentRunsPerProject` and organizations at
 * `maxConcurrentRuns` (null: no organization cap). Counts are updated after each pick, so caps hold within one claim.
 */
export function chooseFairJobs(input: {
  candidates: readonly { id: string; projectId: string | null; organizationId: string; runAfter: Date }[];
  leased: readonly { projectId: string | null; organizationId: string; count: number }[];
  caps: ReadonlyMap<string, { perProject: number; perOrganization: number | null }>;
  limit: number;
}): string[] {
  const projectLoad = new Map<string, number>();
  const orgLoad = new Map<string, number>();
  for (const row of input.leased) {
    if (row.projectId) projectLoad.set(row.projectId, (projectLoad.get(row.projectId) ?? 0) + row.count);
    orgLoad.set(row.organizationId, (orgLoad.get(row.organizationId) ?? 0) + row.count);
  }
  const byAge = [...input.candidates].sort((a, b) => a.runAfter.getTime() - b.runAfter.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  // Rank of each job within its project and within its organization, oldest first.
  const projectRank = new Map<string, number>();
  const orgRank = new Map<string, number>();
  const seenProject = new Map<string, number>();
  const seenOrg = new Map<string, number>();
  for (const job of byAge) {
    const p = projectKey(job);
    seenProject.set(p, (seenProject.get(p) ?? 0) + 1);
    projectRank.set(job.id, seenProject.get(p) as number);
    seenOrg.set(job.organizationId, (seenOrg.get(job.organizationId) ?? 0) + 1);
    orgRank.set(job.id, seenOrg.get(job.organizationId) as number);
  }
  const ordered = [...byAge].sort(
    (a, b) =>
      (projectRank.get(a.id) as number) - (projectRank.get(b.id) as number) ||
      (orgRank.get(a.id) as number) - (orgRank.get(b.id) as number) ||
      a.runAfter.getTime() - b.runAfter.getTime() ||
      (a.id < b.id ? -1 : a.id > b.id ? 1 : 0),
  );
  const picked: string[] = [];
  for (const job of ordered) {
    if (picked.length >= input.limit) break;
    const cap = input.caps.get(job.organizationId) ?? { perProject: Number.MAX_SAFE_INTEGER, perOrganization: null };
    const p = projectKey(job);
    if (job.projectId && (projectLoad.get(p) ?? 0) >= cap.perProject) continue;
    if (cap.perOrganization !== null && (orgLoad.get(job.organizationId) ?? 0) >= cap.perOrganization) continue;
    picked.push(job.id);
    projectLoad.set(p, (projectLoad.get(p) ?? 0) + 1);
    orgLoad.set(job.organizationId, (orgLoad.get(job.organizationId) ?? 0) + 1);
  }
  return picked;
}

/** The highest per-project cap: no project can take more of one claim's candidates. */
const MAX_CANDIDATES_PER_PROJECT = 8;

/**
 * Phase 7 (REQ-42, ADR 0018): the claim's filter for jobs whose queued task's assignee currently runs on an exhausted
 * provider. Release tasks are never excluded (their reviewers decide, REQ-47). A hashed anti-join: the queued tasks of
 * agents on exhausted providers are collected once, not looked up per job (measured 1.6 ms at 1,200 queued jobs against
 * 1.4 ms without the filter; 16 ms against 14 ms at 12,000). It depends on the partial index `Task_queued_assignee_idx`
 * (`"Task"("assigneeAgentId") WHERE status = 'queued'`, P1): with an exhausted provider, at 12,000 queued jobs and
 * 100,000 historical tasks, a claim took 61 ms without it and 26 ms with it; drop or change that index and this filter
 * scans every task. Empty when no provider is exhausted, so the common claim is unchanged. A payload without a task id never matches (COALESCE), so the claim still dead-letters it.
 */
function exhaustedProviderFilter(exhausted: readonly ModelProvider[]): Prisma.Sql {
  if (exhausted.length === 0) return Prisma.empty;
  return Prisma.sql`AND COALESCE("Job".payload->>'taskId', '') NOT IN (
    SELECT t.id::text FROM "Task" t
    JOIN "Agent" a ON a.id = t."assigneeAgentId"
    JOIN "AgentConfigVersion" v ON v.id = a."currentConfigVersionId"
    WHERE t.status = 'queued' AND t.kind <> 'release' AND v.provider::text = ANY(${[...exhausted]}::text[]))`;
}

/**
 * Leases up to `limit` due `run_task` jobs of `queue` with the fair claim (ADR 0017, REQ-87): in one transaction under a
 * transaction advisory lock per queue, so concurrent workers apply the caps exactly. Candidates are ranked (window
 * functions cannot lock), chosen by chooseFairJobs, then leased with FOR UPDATE SKIP LOCKED. Jobs with an unreadable
 * payload are dead-lettered rather than returned. Deploy jobs are never claimed here (their lane claims them).
 *
 * Phase 7 (REQ-42, REQ-48): jobs of non-release tasks whose assignee's current provider is exhausted are filtered out in
 * SQL, before the rank cap and the candidate LIMIT, so they never crowd out other providers' jobs; they stay `queued`
 * and keep their attempts.
 */
export async function claimJobs(
  prisma: PrismaClient,
  input: {
    queue: string;
    workerId: string;
    limit: number;
    leaseMs: number;
    /**
     * S6-3: the run cap of an organization whose `maxConcurrentRuns` is null (the worker passes
     * ceil(WORKER_CONCURRENCY / 2)), so one organization never holds every run slot of a shared host. Absent: no cap.
     */
    defaultOrganizationCap?: number;
  },
): Promise<ClaimedJob[]> {
  if (input.limit <= 0) return [];
  const rows = await prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`aico_claim:${input.queue}`}))`;
    const exhausted = await tx.$queryRaw<{ provider: ModelProvider }[]>`
      SELECT DISTINCT provider::text AS provider FROM "ProviderUsageWindow" WHERE "resetsAt" > now() AND (utilization >= 1 OR limited)`;
    const candidates = await tx.$queryRaw<Candidate[]>`
      SELECT id, "projectId", "organizationId", "runAfter", prank FROM (
        SELECT id, "projectId", "organizationId", "runAfter",
               row_number() OVER (PARTITION BY COALESCE("projectId", id) ORDER BY "runAfter", id) AS prank
        FROM "Job"
        WHERE queue = ${input.queue} AND status = 'queued' AND kind = 'run_task' AND "runAfter" <= now()
          ${exhaustedProviderFilter(exhausted.map((row) => row.provider))}
      ) ranked
      WHERE prank <= ${MAX_CANDIDATES_PER_PROJECT}
      ORDER BY prank, "runAfter", id
      LIMIT ${Math.max(input.limit * 50, 200)}`;
    if (candidates.length === 0) return [];
    const leased = await tx.$queryRaw<{ projectId: string | null; organizationId: string; count: bigint }[]>`
      SELECT "projectId", "organizationId", count(*) AS count FROM "Job"
      WHERE queue = ${input.queue} AND status = 'leased' AND kind = 'run_task'
      GROUP BY "projectId", "organizationId"`;
    const orgIds = [...new Set(candidates.map((c) => c.organizationId))];
    const orgs = await tx.organization.findMany({ where: { id: { in: orgIds } }, select: { id: true, maxConcurrentRunsPerProject: true, maxConcurrentRuns: true } });
    const ids = chooseFairJobs({
      candidates,
      leased: leased.map((row) => ({ projectId: row.projectId, organizationId: row.organizationId, count: Number(row.count) })),
      caps: new Map(orgs.map((org) => [org.id, { perProject: org.maxConcurrentRunsPerProject, perOrganization: org.maxConcurrentRuns ?? input.defaultOrganizationCap ?? null }])),
      limit: input.limit,
    });
    if (ids.length === 0) return [];
    return tx.$queryRaw<ClaimRow[]>`
      UPDATE "Job" AS j
      SET status = 'leased',
          "leaseToken" = gen_random_uuid(),
          "leasedBy" = ${input.workerId},
          "leaseExpiresAt" = now() + ${input.leaseMs} * interval '1 millisecond',
          attempts = j.attempts + 1,
          "updatedAt" = now()
      WHERE j.id IN (SELECT id FROM "Job" WHERE id = ANY(${ids}::uuid[]) AND status = 'queued' FOR UPDATE SKIP LOCKED)
      RETURNING j.id, j."organizationId", j.queue, j.payload, j.attempts, j."maxAttempts", j."leaseToken"`;
  });

  const claimed: ClaimedJob[] = [];
  for (const row of rows) {
    const payload = payloadSchema.safeParse(row.payload);
    if (!payload.success) {
      await prisma.$executeRaw`
        UPDATE "Job" SET status = 'dead', "lastError" = 'Unreadable job payload', "leaseToken" = NULL, "updatedAt" = now()
        WHERE id = ${row.id}::uuid`;
      continue;
    }
    claimed.push({ ...row, taskId: payload.data.taskId });
  }
  return claimed;
}

/** A leased deployment job (Phase 6, ADR 0017): payload `{ deploymentId }` on the deployments queue. */
export interface ClaimedDeployJob {
  id: string;
  organizationId: string;
  queue: string;
  deploymentId: string;
  attempts: number;
  maxAttempts: number;
  leaseToken: string;
}

const deployPayloadSchema = z.object({ deploymentId: z.uuid() });

/** Leases due `deploy` jobs of `queue` (FIFO, outside the run caps); an unreadable payload is dead-lettered. */
export async function claimDeployJobs(
  prisma: PrismaClient,
  input: { queue: string; workerId: string; limit: number; leaseMs: number },
): Promise<ClaimedDeployJob[]> {
  if (input.limit <= 0) return [];
  // F4: rollback and stop first (they reduce exposure), then by age. A malformed payload sorts with the deploys (and is
  // dead-lettered below).
  const rows = await prisma.$queryRaw<ClaimRow[]>`
    UPDATE "Job" AS j
    SET status = 'leased', "leaseToken" = gen_random_uuid(), "leasedBy" = ${input.workerId},
        "leaseExpiresAt" = now() + ${input.leaseMs} * interval '1 millisecond', attempts = j.attempts + 1, "updatedAt" = now()
    WHERE j.id IN (
      SELECT q.id FROM "Job" q
      LEFT JOIN "Deployment" d
        ON d.id = CASE WHEN q.payload->>'deploymentId' ~ '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$' THEN (q.payload->>'deploymentId')::uuid END
      WHERE q.queue = ${input.queue} AND q.status = 'queued' AND q.kind = 'deploy' AND q."runAfter" <= now()
      ORDER BY CASE WHEN d.action IN ('rollback', 'stop') THEN 0 ELSE 1 END, q."runAfter", q.id
      LIMIT ${input.limit}
      FOR UPDATE OF q SKIP LOCKED
    )
    RETURNING j.id, j."organizationId", j.queue, j.payload, j.attempts, j."maxAttempts", j."leaseToken"`;
  const claimed: ClaimedDeployJob[] = [];
  for (const row of rows) {
    const payload = deployPayloadSchema.safeParse(row.payload);
    if (!payload.success) {
      await prisma.$executeRaw`UPDATE "Job" SET status = 'dead', "lastError" = 'Unreadable job payload', "leaseToken" = NULL, "updatedAt" = now() WHERE id = ${row.id}::uuid`;
      continue;
    }
    claimed.push({ id: row.id, organizationId: row.organizationId, queue: row.queue, deploymentId: payload.data.deploymentId, attempts: row.attempts, maxAttempts: row.maxAttempts, leaseToken: row.leaseToken });
  }
  return claimed;
}

/** A leased repository job (ADR 0020, C-3): `link` or `retarget` on the repositories queue. */
export interface ClaimedRepositoryJob {
  id: string;
  organizationId: string;
  queue: string;
  payload: RepositoryJobPayload;
  attempts: number;
  maxAttempts: number;
  leaseToken: string;
}

/** Leases due `repository` jobs of `queue` (FIFO, outside the run caps); an unreadable payload is dead-lettered. */
export async function claimRepositoryJobs(
  prisma: PrismaClient,
  input: { queue: string; workerId: string; limit: number; leaseMs: number },
): Promise<ClaimedRepositoryJob[]> {
  if (input.limit <= 0) return [];
  const rows = await prisma.$queryRaw<ClaimRow[]>`
    UPDATE "Job" AS j
    SET status = 'leased', "leaseToken" = gen_random_uuid(), "leasedBy" = ${input.workerId},
        "leaseExpiresAt" = now() + ${input.leaseMs} * interval '1 millisecond', attempts = j.attempts + 1, "updatedAt" = now()
    WHERE j.id IN (
      SELECT q.id FROM "Job" q
      WHERE q.queue = ${input.queue} AND q.status = 'queued' AND q.kind = 'repository' AND q."runAfter" <= now()
      ORDER BY q."runAfter", q.id
      LIMIT ${input.limit}
      FOR UPDATE OF q SKIP LOCKED
    )
    RETURNING j.id, j."organizationId", j.queue, j.payload, j.attempts, j."maxAttempts", j."leaseToken"`;
  const claimed: ClaimedRepositoryJob[] = [];
  for (const row of rows) {
    const payload = repositoryJobPayloadSchema.safeParse(row.payload);
    if (!payload.success) {
      await prisma.$executeRaw`UPDATE "Job" SET status = 'dead', "lastError" = 'Unreadable job payload', "leaseToken" = NULL, "updatedAt" = now() WHERE id = ${row.id}::uuid`;
      // F2: the repository it was for never stays `provisioning` (runs would wait on it forever).
      const repositoryId = (row.payload as { repositoryId?: unknown } | null)?.repositoryId;
      if (typeof repositoryId === 'string' && UUID_PATTERN.test(repositoryId)) {
        await applyRepositoryJobFailure(prisma, { organizationId: row.organizationId, repositoryId });
      }
      continue;
    }
    claimed.push({ id: row.id, organizationId: row.organizationId, queue: row.queue, payload: payload.data, attempts: row.attempts, maxAttempts: row.maxAttempts, leaseToken: row.leaseToken });
  }
  return claimed;
}

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * A repository job that will never run (dead-lettered: an unreadable payload, the last attempt reaped): its repository
 * leaves `provisioning`. A pending target change fails and keeps the previous target ready (C-29); a link fails
 * `provider_unavailable` (the admin checks again).
 */
export async function applyRepositoryJobFailure(
  db: PrismaClient | Prisma.TransactionClient,
  input: { organizationId: string; repositoryId: string; operation?: 'link' | 'retarget'; branch?: string | null },
): Promise<void> {
  const row = await db.repository.findFirst({ where: { id: input.repositoryId, organizationId: input.organizationId }, select: { status: true, origin: true, pendingTargetBranch: true } });
  if (!row || row.status !== 'provisioning') return;
  const branch = input.branch ?? row.pendingTargetBranch;
  if (row.pendingTargetBranch !== null && input.operation !== 'link' && branch !== null) {
    await db.repository.updateMany({
      where: { id: input.repositoryId, status: 'provisioning', pendingTargetBranch: branch },
      data: { status: 'ready', pendingTargetBranch: null, retargetFailureDetail: 'provider_unavailable', retargetFailedBranch: branch, retargetFailedAt: new Date() },
    });
  } else if (row.origin === 'linked' && input.operation !== 'retarget') {
    await db.repository.updateMany({
      where: { id: input.repositoryId, status: 'provisioning', origin: 'linked', pendingTargetBranch: null },
      data: { status: 'failed', failureDetail: 'provider_unavailable', incompatibleReason: null },
    });
  }
}

/**
 * Extends any held lane job lease (the deployments, integrations and repository lanes use it); false when the lease is
 * gone (expired and reclaimed, or finished elsewhere). The task lane uses `renewLease`, which also reads the project status.
 */
export async function renewJobLease(prisma: PrismaClient, job: { id: string; leaseToken: string }, leaseMs: number): Promise<boolean> {
  const count = await prisma.$executeRaw`
    UPDATE "Job" SET "leaseExpiresAt" = now() + ${leaseMs} * interval '1 millisecond', "updatedAt" = now()
    WHERE id = ${job.id}::uuid AND "leaseToken" = ${job.leaseToken}::uuid AND status = 'leased'`;
  return count === 1;
}

/**
 * Extends a held lease and reads the task's project status in the same round trip, so the heartbeat can stop a run
 * whose project is being cancelled (REQ-6). `held: false` means the lease is gone (expired and reclaimed, or
 * finished elsewhere).
 */
export async function renewLease(
  prisma: PrismaClient,
  job: ClaimedJob,
  leaseMs: number,
): Promise<{ held: boolean; projectStatus: ProjectStatus | null }> {
  const rows = await prisma.$queryRaw<{ projectStatus: ProjectStatus | null }[]>`
    UPDATE "Job"
    SET "leaseExpiresAt" = now() + ${leaseMs} * interval '1 millisecond', "updatedAt" = now()
    WHERE id = ${job.id}::uuid AND "leaseToken" = ${job.leaseToken}::uuid AND status = 'leased'
    RETURNING (
      SELECT p.status::text FROM "Task" t JOIN "Project" p ON p.id = t."projectId" WHERE t.id = ${job.taskId}::uuid
    ) AS "projectStatus"`;
  return { held: rows.length === 1, projectStatus: rows[0]?.projectStatus ?? null };
}

export interface LockedJob {
  id: string;
  status: 'queued' | 'leased' | 'done' | 'dead';
  leaseToken: string | null;
  attempts: number;
  maxAttempts: number;
  expired: boolean;
}

export async function lockJob(tx: Prisma.TransactionClient, jobId: string): Promise<LockedJob | null> {
  const rows = await tx.$queryRaw<LockedJob[]>`
    SELECT id, status::text AS status, "leaseToken", attempts, "maxAttempts",
           ("leaseExpiresAt" IS NOT NULL AND "leaseExpiresAt" < now()) AS expired
    FROM "Job" WHERE id = ${jobId}::uuid FOR UPDATE`;
  return rows[0] ?? null;
}

export function holdsLease(locked: LockedJob | null, job: ClaimedJob): boolean {
  return locked !== null && locked.status === 'leased' && locked.leaseToken === job.leaseToken;
}

/**
 * Serializes organization-wide checks (the project cap). Always taken before any project lock in the same transaction,
 * never after one.
 */
export async function lockOrganizationRow(tx: Prisma.TransactionClient, organizationId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Organization" WHERE id = ${organizationId}::uuid FOR NO KEY UPDATE`;
}

/**
 * Serializes everything that changes one project's task graph and status. Lock order: worker job → project → agent;
 * API organization → project → approval → agent. The API
 * never waits on a job row (setQueuedJobsRunAfter skips locked ones; a retried job is never leased).
 */
export async function lockProject(tx: Prisma.TransactionClient, projectId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Project" WHERE id = ${projectId}::uuid FOR NO KEY UPDATE`;
}

export async function lockAgentRow(tx: Prisma.TransactionClient, agentId: string): Promise<void> {
  await tx.$queryRaw`SELECT id FROM "Agent" WHERE id = ${agentId}::uuid FOR NO KEY UPDATE`;
}

export async function finishJob(tx: Prisma.TransactionClient, jobId: string, status: 'done' | 'dead', lastError?: string): Promise<void> {
  await tx.$executeRaw`
    UPDATE "Job"
    SET status = ${status}::"JobStatus", "leaseToken" = NULL, "leaseExpiresAt" = NULL,
        "lastError" = COALESCE(${lastError ?? null}, "lastError"), "updatedAt" = now()
    WHERE id = ${jobId}::uuid`;
}

/**
 * Back in line after `delayMs` (database clock), or at `runAfter` (Phase 7 deferral to a window reset). `refundAttempt`
 * undoes the claim's increment (worker shutdown, release wait, usage-window deferral). `deferrals`: `increment` on a
 * rate-limit deferral (REQ-50 loop guard), `reset` after a successful model call.
 */
export async function requeueJob(
  tx: Prisma.TransactionClient,
  jobId: string,
  input: { delayMs: number; runAfter?: Date; lastError?: string; refundAttempt?: boolean; deferrals?: 'increment' | 'reset' },
): Promise<void> {
  const runAfter = input.runAfter ? Prisma.sql`${input.runAfter}::timestamptz` : Prisma.sql`now() + ${input.delayMs} * interval '1 millisecond'`;
  const deferrals = input.deferrals === 'increment' ? Prisma.sql`deferrals + 1` : input.deferrals === 'reset' ? Prisma.sql`0` : Prisma.sql`deferrals`;
  await tx.$executeRaw`
    UPDATE "Job"
    SET status = 'queued', "leaseToken" = NULL, "leasedBy" = NULL, "leaseExpiresAt" = NULL,
        "runAfter" = ${runAfter},
        attempts = attempts - ${input.refundAttempt ? 1 : 0},
        deferrals = ${deferrals},
        "lastError" = COALESCE(${input.lastError ?? null}, "lastError"), "updatedAt" = now()
    WHERE id = ${jobId}::uuid`;
}

/** REQ-50: the job's consecutive rate-limit deferrals since its last successful model call. */
export async function jobDeferrals(tx: Prisma.TransactionClient, jobId: string): Promise<number> {
  const rows = await tx.$queryRaw<{ deferrals: number }[]>`SELECT deferrals FROM "Job" WHERE id = ${jobId}::uuid`;
  return rows[0]?.deferrals ?? 0;
}

/** REQ-50: a successful model call ends a run of deferrals. */
export async function resetJobDeferrals(tx: Prisma.TransactionClient, jobId: string): Promise<void> {
  await tx.$executeRaw`UPDATE "Job" SET deferrals = 0 WHERE id = ${jobId}::uuid AND deferrals <> 0`;
}

/** Expired leases of `queue` (only jobs of `kind` when given: a lane never reaps another lane's jobs, C-3). */
export async function expiredLeaseJobIds(prisma: PrismaClient, queue: string, limit: number, kind?: 'run_task' | 'deploy' | 'repository'): Promise<string[]> {
  const kindFilter = kind ? Prisma.sql`AND kind = ${kind}::"JobKind"` : Prisma.empty;
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Job" WHERE queue = ${queue} AND status = 'leased' AND "leaseExpiresAt" < now() ${kindFilter}
    ORDER BY "leaseExpiresAt" LIMIT ${limit}`;
  return rows.map((row) => row.id);
}

/** A paused project's waiting jobs are pushed this far out (resume makes them due again), so pollers skip them. */
export const PAUSED_JOB_DEFER_MS = 60 * 60_000;

/**
 * Sets when a project's waiting (queued, not leased) jobs become due: now on resume, PAUSED_JOB_DEFER_MS ahead on
 * pause (perf F6). SKIP LOCKED: a job row another transaction holds is left alone rather than waited on (no lock
 * cycle with the worker's job → project order). Job payloads are written only by the orchestrator (always a uuid).
 */
export async function setQueuedJobsRunAfter(
  tx: Prisma.TransactionClient,
  input: { organizationId: string; projectId: string; delayMs: number },
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "Job" SET "runAfter" = now() + ${input.delayMs} * interval '1 millisecond', "updatedAt" = now()
    WHERE id IN (
      SELECT j.id FROM "Job" j
      WHERE j."organizationId" = ${input.organizationId}::uuid AND j.status = 'queued' AND j.kind = 'run_task'
        AND j."projectId" = ${input.projectId}::uuid
      FOR UPDATE OF j SKIP LOCKED
    )`;
}
