import type { Prisma, PrismaClient } from '@aico/database';
import { INTEGRATIONS_QUEUE } from '@aico/shared';
import { z } from 'zod';

/**
 * The integrations queue (ADR 0019): MCP OAuth discovery and exchange, tool syncs, board syncs and item details, claimed
 * by the worker's integrations lane only. Payloads carry ids only, never a secret, URL or ticket text. Jobs have no
 * project, so the fair run claim (ADR 0017) never sees them, and the run and deploy claims filter their own kinds.
 *
 * `enqueueIntegrationJob` is re-exported by `@aico/orchestration/control` for the API. Lock order: the API takes
 * organization → connection; the worker job → connection. This module adds only the connection row lock.
 */

export const INTEGRATION_JOB_KINDS = ['mcp_oauth_discover', 'mcp_oauth_exchange', 'mcp_sync_tools', 'board_sync', 'item_details'] as const;
export type IntegrationJobKind = (typeof INTEGRATION_JOB_KINDS)[number];

/** Retries: three claims, then dead (the lane fails `auth`, `blocked_address` and `protocol` errors at once). */
export const INTEGRATION_JOB_MAX_ATTEMPTS = 3;

export type IntegrationJob =
  | { kind: 'mcp_oauth_discover' | 'mcp_oauth_exchange' | 'mcp_sync_tools'; connectionId: string }
  /** `boardId` null: discover the connection's boards; otherwise sync that board's items. */
  | { kind: 'board_sync'; connectionId: string; boardId: string | null }
  /** Amendment 2: fetch the descriptions of the items listed in the ExternalItemDetailRequest row `requestId`. */
  | { kind: 'item_details'; connectionId: string; boardId: string; requestId: string };

type Tx = Prisma.TransactionClient;

export class IntegrationQueueError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'IntegrationQueueError';
  }
}

function payloadOf(job: IntegrationJob): Prisma.InputJsonObject {
  switch (job.kind) {
    case 'board_sync':
      return { connectionId: job.connectionId, boardId: job.boardId };
    case 'item_details':
      return { connectionId: job.connectionId, boardId: job.boardId, requestId: job.requestId };
    default:
      return { connectionId: job.connectionId };
  }
}

const boardOf = (job: IntegrationJob): string | null => (job.kind === 'board_sync' || job.kind === 'item_details' ? job.boardId : null);

/**
 * Queues an integration job in the caller's transaction, under the connection's row lock (FOR NO KEY UPDATE), which
 * also proves the connection (and board, and detail request) belong to `organizationId`: otherwise it throws
 * IntegrationQueueError (callers check existence first and answer 404 themselves).
 *
 * At most one queued or leased job per (kind, connection, board) (REQ-43, C-28): when one is pending, nothing is added
 * and `{ enqueued: false, jobId }` names it. A running job that must run again (e.g. its result was discarded because
 * the credential changed) passes its own id as `excludeJobId`. `item_details` jobs are one per detail request instead.
 */
export async function enqueueIntegrationJob(
  tx: Tx,
  input: { organizationId: string; job: IntegrationJob; queue?: string; runAfter?: Date; excludeJobId?: string },
): Promise<{ enqueued: boolean; jobId: string }> {
  const { job, organizationId } = input;
  const queue = input.queue ?? INTEGRATIONS_QUEUE;
  const locked = await tx.$queryRaw<{ id: string }[]>`
    SELECT id FROM "McpConnection" WHERE id = ${job.connectionId}::uuid AND "organizationId" = ${organizationId}::uuid
    FOR NO KEY UPDATE`;
  if (locked.length === 0) throw new IntegrationQueueError('MCP connection not found in this organization');
  const boardId = boardOf(job);
  if (boardId !== null) {
    const board = await tx.externalBoard.findFirst({ where: { id: boardId, connectionId: job.connectionId, organizationId }, select: { id: true } });
    if (!board) throw new IntegrationQueueError('External board not found on this connection');
  }

  let idempotencyKey: string;
  if (job.kind === 'item_details') {
    const request = await tx.externalItemDetailRequest.findFirst({
      where: { id: job.requestId, boardId: job.boardId, connectionId: job.connectionId, organizationId },
      select: { id: true },
    });
    if (!request) throw new IntegrationQueueError('Item detail request not found on this board');
    idempotencyKey = `item_details:${job.requestId}`;
    const existing = await tx.job.findUnique({ where: { idempotencyKey }, select: { id: true } });
    if (existing) return { enqueued: false, jobId: existing.id };
  } else {
    const pending = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "Job"
      WHERE queue = ${queue} AND kind = ${job.kind}::"JobKind" AND status IN ('queued', 'leased')
        AND payload->>'connectionId' = ${job.connectionId}
        AND (payload->>'boardId') IS NOT DISTINCT FROM ${boardId}::text
        AND id IS DISTINCT FROM ${input.excludeJobId ?? null}::uuid
      ORDER BY id LIMIT 1`;
    if (pending[0]) return { enqueued: false, jobId: pending[0].id };
    // Unique per insert: the pending check above (under the row lock) is what dedupes.
    idempotencyKey = `${job.kind}:${job.connectionId}:${boardId ?? 'all'}:${globalThis.crypto.randomUUID()}`;
  }

  const created = await tx.job.create({
    data: {
      organizationId,
      queue,
      kind: job.kind,
      payload: payloadOf(job),
      idempotencyKey,
      maxAttempts: INTEGRATION_JOB_MAX_ATTEMPTS,
      ...(input.runAfter ? { runAfter: input.runAfter } : {}),
    },
    select: { id: true },
  });
  return { enqueued: true, jobId: created.id };
}

/** A leased integration job. */
export interface ClaimedIntegrationJob {
  id: string;
  organizationId: string;
  queue: string;
  leaseToken: string;
  /** Claims so far, including this one. */
  attempts: number;
  maxAttempts: number;
  job: IntegrationJob;
}

const connectionPayload = z.object({ connectionId: z.uuid() });
const payloadSchemas = {
  mcp_oauth_discover: connectionPayload,
  mcp_oauth_exchange: connectionPayload,
  mcp_sync_tools: connectionPayload,
  board_sync: z.object({ connectionId: z.uuid(), boardId: z.uuid().nullable() }),
  item_details: z.object({ connectionId: z.uuid(), boardId: z.uuid(), requestId: z.uuid() }),
} as const;

function parseJob(kind: IntegrationJobKind, payload: unknown): IntegrationJob | null {
  switch (kind) {
    case 'board_sync': {
      const parsed = payloadSchemas.board_sync.safeParse(payload);
      return parsed.success ? { kind, connectionId: parsed.data.connectionId, boardId: parsed.data.boardId } : null;
    }
    case 'item_details': {
      const parsed = payloadSchemas.item_details.safeParse(payload);
      return parsed.success ? { kind, ...parsed.data } : null;
    }
    default: {
      const parsed = payloadSchemas[kind].safeParse(payload);
      return parsed.success ? { kind, connectionId: parsed.data.connectionId } : null;
    }
  }
}

interface IntegrationClaimRow {
  id: string;
  organizationId: string;
  queue: string;
  kind: IntegrationJobKind;
  payload: unknown;
  attempts: number;
  maxAttempts: number;
  leaseToken: string;
  runAfter: Date;
}

/**
 * Leases up to `limit` due integration jobs of `queue`, FIFO by (runAfter, id), with FOR UPDATE SKIP LOCKED so
 * concurrent lanes never lease the same row. Only the integration kinds are claimed. A job whose payload does not
 * parse is dead-lettered (`Unreadable job payload`) rather than returned.
 */
export async function claimIntegrationJobs(
  prisma: PrismaClient,
  input: { queue: string; workerId: string; limit: number; leaseMs: number },
): Promise<ClaimedIntegrationJob[]> {
  if (input.limit <= 0) return [];
  const rows = await prisma.$queryRaw<IntegrationClaimRow[]>`
    UPDATE "Job" AS j
    SET status = 'leased', "leaseToken" = gen_random_uuid(), "leasedBy" = ${input.workerId},
        "leaseExpiresAt" = now() + ${input.leaseMs} * interval '1 millisecond', attempts = j.attempts + 1, "updatedAt" = now()
    WHERE j.id IN (
      SELECT q.id FROM "Job" q
      WHERE q.queue = ${input.queue} AND q.status = 'queued' AND q."runAfter" <= now()
        AND q.kind IN ('mcp_oauth_discover', 'mcp_oauth_exchange', 'mcp_sync_tools', 'board_sync', 'item_details')
      ORDER BY q."runAfter", q.id
      LIMIT ${input.limit}
      FOR UPDATE OF q SKIP LOCKED
    )
    RETURNING j.id, j."organizationId", j.queue, j.kind::text AS kind, j.payload, j.attempts, j."maxAttempts", j."leaseToken", j."runAfter"`;
  // UPDATE … RETURNING does not keep the subquery's order.
  rows.sort((a, b) => a.runAfter.getTime() - b.runAfter.getTime() || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const claimed: ClaimedIntegrationJob[] = [];
  for (const row of rows) {
    const job = parseJob(row.kind, row.payload);
    if (!job) {
      await prisma.$executeRaw`
        UPDATE "Job" SET status = 'dead', "lastError" = 'Unreadable job payload', "leaseToken" = NULL, "leaseExpiresAt" = NULL, "updatedAt" = now()
        WHERE id = ${row.id}::uuid`;
      continue;
    }
    claimed.push({ id: row.id, organizationId: row.organizationId, queue: row.queue, leaseToken: row.leaseToken, attempts: row.attempts, maxAttempts: row.maxAttempts, job });
  }
  return claimed;
}
