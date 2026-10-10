import { Prisma, type PrismaClient } from '@aico/database';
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

/** Leases up to `limit` due jobs. Jobs with an unreadable payload are dead-lettered rather than returned. */
export async function claimJobs(
  prisma: PrismaClient,
  input: { queue: string; workerId: string; limit: number; leaseMs: number },
): Promise<ClaimedJob[]> {
  if (input.limit <= 0) return [];
  const rows = await prisma.$queryRaw<ClaimRow[]>`
    UPDATE "Job" AS j
    SET status = 'leased',
        "leaseToken" = gen_random_uuid(),
        "leasedBy" = ${input.workerId},
        "leaseExpiresAt" = now() + ${input.leaseMs} * interval '1 millisecond',
        attempts = j.attempts + 1,
        "updatedAt" = now()
    WHERE j.id IN (
      SELECT id FROM "Job"
      WHERE queue = ${input.queue} AND status = 'queued' AND "runAfter" <= now()
      ORDER BY "runAfter", id
      LIMIT ${input.limit}
      FOR UPDATE SKIP LOCKED
    )
    RETURNING j.id, j."organizationId", j.queue, j.payload, j.attempts, j."maxAttempts", j."leaseToken"`;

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

/** Extends a held lease. False means the lease is gone (expired and reclaimed, or finished elsewhere). */
export async function renewLease(prisma: PrismaClient, job: ClaimedJob, leaseMs: number): Promise<boolean> {
  const count = await prisma.$executeRaw`
    UPDATE "Job"
    SET "leaseExpiresAt" = now() + ${leaseMs} * interval '1 millisecond', "updatedAt" = now()
    WHERE id = ${job.id}::uuid AND "leaseToken" = ${job.leaseToken}::uuid AND status = 'leased'`;
  return count === 1;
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

/** Serializes everything that changes one project's task graph and status. Lock order: job → project → agent. */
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

/** Back in line after `delayMs` (database clock). `refundAttempt` undoes the claim's increment (worker shutdown). */
export async function requeueJob(
  tx: Prisma.TransactionClient,
  jobId: string,
  input: { delayMs: number; lastError?: string; refundAttempt?: boolean },
): Promise<void> {
  await tx.$executeRaw`
    UPDATE "Job"
    SET status = 'queued', "leaseToken" = NULL, "leasedBy" = NULL, "leaseExpiresAt" = NULL,
        "runAfter" = now() + ${input.delayMs} * interval '1 millisecond',
        attempts = attempts - ${input.refundAttempt ? 1 : 0},
        "lastError" = COALESCE(${input.lastError ?? null}, "lastError"), "updatedAt" = now()
    WHERE id = ${jobId}::uuid`;
}

export async function expiredLeaseJobIds(prisma: PrismaClient, queue: string, limit: number): Promise<string[]> {
  const rows = await prisma.$queryRaw<{ id: string }[]>`
    SELECT id FROM "Job" WHERE queue = ${queue} AND status = 'leased' AND "leaseExpiresAt" < now()
    ORDER BY "leaseExpiresAt" LIMIT ${limit}`;
  return rows.map((row) => row.id);
}

/** Today's (UTC, database clock) spend for an agent across all its configuration versions. */
export async function spentTodayUsd(tx: Prisma.TransactionClient, organizationId: string, agentId: string): Promise<Prisma.Decimal> {
  const rows = await tx.$queryRaw<{ total: string }[]>`
    SELECT COALESCE(SUM("costUsd"), 0)::text AS total FROM "CostRecord"
    WHERE "organizationId" = ${organizationId}::uuid AND "agentId" = ${agentId}::uuid
      AND "createdAt" >= (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC')`;
  return new Prisma.Decimal(rows[0]?.total ?? '0');
}
