import { Prisma, type PrismaClient } from '@aico/database';
import { enqueueIntegrationJob } from '@aico/orchestration/control';
import {
  AUDIT_ACTIONS,
  type EnqueueResponse,
  type ExternalItemListResponse,
  type ExternalItemsQuery,
  INTEGRATION_LIMITS,
  type RequestItemDetailsBody,
} from '@aico/shared';
import { z } from 'zod';
import { recordAudit } from '../../lib/audit.ts';
import { badRequest, notFound } from '../../lib/errors.ts';
import { lockMcpConnection } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { type IntegrationsContext, refusal } from './common.ts';
import { boardSelect, type ItemRow, toBoardDto, toItemDto } from './mappers.ts';

/**
 * External boards and items (ADR 0019, REQ-17–19, Amendment 2): snapshots written by the worker; the API lists them and
 * queues refreshes. GETs never enqueue (C-29): the picker calls the sync mutation when a board is stale.
 */

type Tx = Prisma.TransactionClient;

export async function listBoards(prisma: PrismaClient, ctx: OrgContext, connectionId: string) {
  const connection = await prisma.mcpConnection.findFirst({ where: { id: connectionId, organizationId: ctx.organizationId }, select: { id: true } });
  if (!connection) throw notFound('MCP server');
  const rows = await prisma.externalBoard.findMany({
    where: { connectionId, organizationId: ctx.organizationId },
    select: boardSelect,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return { items: rows.map(toBoardDto) };
}

/** The board and its connection, under the connection's row lock; 404 for another organization's board. */
async function lockedBoard(tx: Tx, ctx: OrgContext, boardId: string) {
  const board = await tx.externalBoard.findFirst({ where: { id: boardId, organizationId: ctx.organizationId }, select: { id: true, name: true, connectionId: true } });
  if (!board || !(await lockMcpConnection(tx, ctx.organizationId, board.connectionId))) throw notFound('Board');
  const connection = await tx.mcpConnection.findUniqueOrThrow({ where: { id: board.connectionId }, select: { status: true, boardProvider: true } });
  if (connection.status === 'disabled') throw refusal(409, 'connection_disabled', 'This MCP server is disabled. Enable it first.');
  return { board, connection };
}

/** REQ-18, REQ-43: Refresh from <provider> queues one item sync of the board (or reports the pending one). 202. */
export async function syncBoard(prisma: PrismaClient, ctx: OrgContext, context: IntegrationsContext, boardId: string, ip: string | null): Promise<EnqueueResponse> {
  return prisma.$transaction(async (tx) => {
    const { board, connection } = await lockedBoard(tx, ctx, boardId);
    const { enqueued } = await enqueueIntegrationJob(tx, {
      organizationId: ctx.organizationId,
      job: { kind: 'board_sync', connectionId: board.connectionId, boardId },
      queue: context.queue,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.EXTERNAL_BOARD_SYNC_REQUESTED,
      targetType: 'external_board',
      targetId: boardId,
      metadata: { boardId, connectionId: board.connectionId, name: board.name, provider: connection.boardProvider, enqueued },
      ip,
    });
    return { enqueued };
  });
}

/** The ids the caller selected that are not live items of this board (gone, removed, or not this board's). */
export async function missingItemIds(db: Tx | PrismaClient, organizationId: string, boardId: string, itemIds: readonly string[]) {
  const rows = await db.externalItem.findMany({ where: { id: { in: [...itemIds] }, boardId, organizationId, removedAt: null }, select: { id: true } });
  const found = new Set(rows.map((row) => row.id));
  return itemIds.filter((id) => !found.has(id));
}

/** 404 `items_not_found`: only the caller's own ids are echoed, so nothing about other boards leaks (UX §18). */
export function itemsNotFound(missing: string[]) {
  const count = missing.length;
  return refusal(404, 'items_not_found', `${count} of the selected ${count === 1 ? 'task is' : 'tasks are'} no longer on the board.`, {
    missingCount: count,
    missingItemIds: missing,
  });
}

/**
 * Amendment 2: POST /external-boards/:id/details asks the worker for the descriptions of the selected items whose
 * details were never fetched (one ExternalItemDetailRequest + one item_details job). Nothing to fetch, or every such
 * item already in a pending request → 202 `{enqueued: false}`.
 */
export async function requestItemDetails(
  prisma: PrismaClient,
  ctx: OrgContext,
  context: IntegrationsContext,
  boardId: string,
  body: RequestItemDetailsBody,
  ip: string | null,
): Promise<EnqueueResponse> {
  return prisma.$transaction(async (tx) => {
    const { board } = await lockedBoard(tx, ctx, boardId);
    const missing = await missingItemIds(tx, ctx.organizationId, boardId, body.itemIds);
    if (missing.length > 0) throw itemsNotFound(missing);
    const unfetched = new Set(
      (await tx.externalItem.findMany({ where: { id: { in: body.itemIds }, boardId, organizationId: ctx.organizationId, detailsFetchedAt: null }, select: { id: true } })).map((r) => r.id),
    );
    const needed = body.itemIds.filter((id) => unfetched.has(id));
    if (needed.length === 0) return { enqueued: false };
    // Serialized by the connection lock: requests of queued or running item_details jobs of this board.
    const pending = await tx.$queryRaw<{ requestId: string }[]>`
      SELECT payload->>'requestId' AS "requestId" FROM "Job"
      WHERE queue = ${context.queue} AND kind = 'item_details' AND status IN ('queued', 'leased')
        AND "organizationId" = ${ctx.organizationId}::uuid AND payload->>'boardId' = ${boardId}`;
    if (pending.length > 0) {
      const requests = await tx.externalItemDetailRequest.findMany({
        where: { id: { in: pending.map((p) => p.requestId) }, organizationId: ctx.organizationId },
        select: { itemIds: true },
      });
      const covered = new Set(requests.flatMap((r) => r.itemIds));
      if (needed.every((id) => covered.has(id))) return { enqueued: false };
    }
    const request = await tx.externalItemDetailRequest.create({
      data: { organizationId: ctx.organizationId, connectionId: board.connectionId, boardId, itemIds: needed, requestedById: ctx.userId },
      select: { id: true },
    });
    const { enqueued } = await enqueueIntegrationJob(tx, {
      organizationId: ctx.organizationId,
      job: { kind: 'item_details', connectionId: board.connectionId, boardId, requestId: request.id },
      queue: context.queue,
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.EXTERNAL_BOARD_DETAILS_REQUESTED,
      targetType: 'external_board',
      targetId: boardId,
      metadata: { boardId, connectionId: board.connectionId, name: board.name, itemCount: needed.length },
      ip,
    });
    return { enqueued };
  });
}

/** Opaque keyset cursor: the last row's (externalUpdatedAt, id). */
const cursorSchema = z.tuple([z.iso.datetime().nullable(), z.uuid()]);

function encodeCursor(row: { externalUpdatedAt: Date | null; id: string }): string {
  return Buffer.from(JSON.stringify([row.externalUpdatedAt?.toISOString() ?? null, row.id]), 'utf8').toString('base64url');
}

function decodeCursor(cursor: string): { updatedAt: Date | null; id: string } {
  try {
    const [updatedAt, id] = cursorSchema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')));
    return { updatedAt: updatedAt === null ? null : new Date(updatedAt), id };
  } catch {
    throw badRequest('The page cursor is not valid. Start from the first page.');
  }
}

/** `%`, `_` and `\` match literally (REQ-19, AC-26). */
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

/**
 * GET /external-boards/:id/items (REQ-19): 50 per page in (externalUpdatedAt DESC NULLS LAST, id DESC) order, keyset
 * paginated; `q` matches title or key case-insensitively; `status` exact; removed items only with `includeRemoved`;
 * `ids` restricts to those items (the Select step's re-check). `statuses`: the board's distinct live statuses.
 * Descriptions are clipped to 300 characters (`descriptionTruncated` then true); preview and import read the full text.
 */
export async function listItems(prisma: PrismaClient, ctx: OrgContext, boardId: string, query: ExternalItemsQuery): Promise<ExternalItemListResponse> {
  const board = await prisma.externalBoard.findFirst({ where: { id: boardId, organizationId: ctx.organizationId }, select: { id: true } });
  if (!board) throw notFound('Board');
  const conditions: Prisma.Sql[] = [Prisma.sql`"boardId" = ${boardId}::uuid`, Prisma.sql`"organizationId" = ${ctx.organizationId}::uuid`];
  if (!query.includeRemoved) conditions.push(Prisma.sql`"removedAt" IS NULL`);
  if (query.q) {
    const pattern = likePattern(query.q);
    conditions.push(Prisma.sql`(title ILIKE ${pattern} ESCAPE '\\' OR key ILIKE ${pattern} ESCAPE '\\')`);
  }
  if (query.status !== undefined) conditions.push(Prisma.sql`status = ${query.status}`);
  if (query.ids) conditions.push(query.ids.length === 0 ? Prisma.sql`FALSE` : Prisma.sql`id = ANY(${query.ids}::uuid[])`);
  if (query.cursor) {
    const cursor = decodeCursor(query.cursor);
    conditions.push(
      cursor.updatedAt === null
        ? Prisma.sql`("externalUpdatedAt" IS NULL AND id < ${cursor.id}::uuid)`
        : Prisma.sql`("externalUpdatedAt" < ${cursor.updatedAt} OR ("externalUpdatedAt" = ${cursor.updatedAt} AND id < ${cursor.id}::uuid) OR "externalUpdatedAt" IS NULL)`,
    );
  }
  const limit = INTEGRATION_LIMITS.itemsPageSize;
  // F3: the picker shows a line of each description; a page of 50 full descriptions (≤ 20,000 characters each) is not
  // sent. left() counts characters, so a surrogate pair is never split.
  const listMax = INTEGRATION_LIMITS.itemDescriptionListMax;
  const rows = await prisma.$queryRaw<ItemRow[]>`
    SELECT id, key, title, left(description, ${listMax}) AS description,
           ("descriptionTruncated" OR char_length(description) > ${listMax}) AS "descriptionTruncated",
           "detailsFetchedAt", "detailsFailed", status, url, labels, assignee,
           "externalUpdatedAt", "removedAt"
    FROM "ExternalItem"
    WHERE ${Prisma.join(conditions, ' AND ')}
    ORDER BY "externalUpdatedAt" DESC NULLS LAST, id DESC
    LIMIT ${limit + 1}`;
  const statuses = await prisma.$queryRaw<{ status: string }[]>`
    SELECT DISTINCT status COLLATE "C" AS status FROM "ExternalItem"
    WHERE "boardId" = ${boardId}::uuid AND "organizationId" = ${ctx.organizationId}::uuid AND "removedAt" IS NULL AND status IS NOT NULL
    ORDER BY 1
    LIMIT ${INTEGRATION_LIMITS.itemStatusesMax}`;
  const page = rows.slice(0, limit);
  const last = page.at(-1);
  return {
    items: page.map(toItemDto),
    nextCursor: rows.length > limit && last ? encodeCursor(last) : null,
    statuses: statuses.map((row) => row.status),
  };
}
