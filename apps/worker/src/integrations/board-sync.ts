import { uuidv7 } from '@aico/artifact-store';
import type { ExternalBoard, McpConnection } from '@aico/database';
import { INTEGRATION_LIMITS, type McpStatusDetail } from '@aico/shared';
import { cleanText, clip, httpsUrlOrNull, lineOrNull } from '../boards/normalize.ts';
import type { BoardAdapter, ExternalItemInput } from '../boards/types.ts';
import { type IntegrationsContext, type JobResult, type JobRun, TX_OPTIONS } from './context.ts';
import { CREDENTIAL_CODES } from './failures.ts';
import { assertLive, failConnection, loadConnection, lockForWrite } from './jobs.ts';
import { withConnectionSession } from './secrets.ts';

/**
 * Board jobs of the integrations lane (ADR 0019, Amendment 2): board discovery (`board_sync` without a board), item
 * sync of one board (`board_sync` with a board) and item details (`item_details`). Items are written with one
 * `INSERT … ON CONFLICT` statement (C-27); external text is clipped, NUL-free and well-formed; URLs are https only.
 */

const EXTERNAL_ID_MAX = 500;
const BOARD_NAME_MAX = 200;
const BOARD_PATH_MAX = 500;
const STATUS_MAX = 200;
const LABEL_MAX = 100;
const LABELS_MAX = 20;
const ASSIGNEE_MAX = 200;
/** Pages of one item sync at most (a server whose cursor never ends cannot hold the job). */
const MAX_ITEM_PAGES = 50;
/** Items removed at the source are kept as tombstones this long (an import or a picker may still name them). */
export const TOMBSTONE_RETENTION_MS = 30 * 24 * 60 * 60_000;
/**
 * Tombstones purged by one sync at most: the purge runs in the sync's write transaction, so it is bounded (a board that
 * lost thousands of items at once is cleaned over successive syncs, about 1,000 rows each, well inside ITEM_TX_OPTIONS).
 */
export const TOMBSTONE_PURGE_MAX = 1_000;
/** Item writes of a full board: one statement, but up to 1,000 rows. */
const ITEM_TX_OPTIONS = { timeout: 30_000, maxWait: 10_000 } as const;

function externalIdOf(value: string): string | null {
  const id = cleanText(value);
  return id === '' || id.length > EXTERNAL_ID_MAX ? null : id;
}

function adapterOf(ctx: IntegrationsContext, conn: McpConnection): BoardAdapter | null {
  return conn.boardProvider === 'none' ? null : ctx.registry.get(conn.boardProvider);
}

/** A connection a board job may use: present, enabled, signed in. */
function usable(conn: McpConnection | null): conn is McpConnection {
  return conn !== null && conn.status !== 'disabled' && conn.status !== 'pending_auth' && conn.secretCiphertext !== null;
}

// ---------------------------------------------------------------------------------------------------------------------
// board_sync

export async function runBoardSync(ctx: IntegrationsContext, run: JobRun): Promise<JobResult> {
  const job = run.claimed.job;
  if (job.kind !== 'board_sync') throw new Error('Not a board sync job');
  const conn = await loadConnection(ctx, run);
  if (!conn) return { outcome: 'missing' };
  if (!usable(conn)) return { outcome: 'not_usable' };
  const adapter = adapterOf(ctx, conn);
  if (!adapter) return { outcome: 'no_adapter' };
  return job.boardId === null ? discoverBoards(ctx, run, conn, adapter) : syncItems(ctx, run, conn, adapter, job.boardId);
}

/** REQ-17: at most 50 boards, upserted by (connection, externalId); boards no longer returned are deleted (A-10). */
async function discoverBoards(ctx: IntegrationsContext, run: JobRun, conn: McpConnection, adapter: BoardAdapter): Promise<JobResult> {
  const limit = INTEGRATION_LIMITS.boardsPerConnection;
  const listed = await withConnectionSession(ctx, conn, (session) => adapter.listBoards(session, limit), { signal: run.signal });
  assertLive(run);
  const seen = new Map<string, { name: string; path: string | null; url: string | null }>();
  let skipped = listed.skipped;
  for (const board of listed.boards) {
    const externalId = externalIdOf(board.externalId);
    if (externalId === null || seen.has(externalId)) {
      skipped++;
      continue;
    }
    if (seen.size >= limit) break;
    seen.set(externalId, { name: lineOrNull(board.name, BOARD_NAME_MAX) ?? 'Untitled', path: lineOrNull(board.path, BOARD_PATH_MAX), url: httpsUrlOrNull(board.url) });
  }
  return ctx.prisma.$transaction(async (tx) => {
    const row = await lockForWrite(tx, run, conn.credentialRevision);
    if (!row) return { outcome: 'gone' };
    if (row.boardProvider !== conn.boardProvider) return { outcome: 'provider_changed' };
    const removed = await tx.externalBoard.deleteMany({ where: { connectionId: row.id, externalId: { notIn: [...seen.keys()] } } });
    for (const [externalId, board] of seen) {
      await tx.externalBoard.upsert({
        where: { connectionId_externalId: { connectionId: row.id, externalId } },
        create: { organizationId: row.organizationId, connectionId: row.id, externalId, ...board },
        update: board,
      });
    }
    return { outcome: 'boards', counts: { boards: seen.size, removed: removed.count, skipped } };
  }, TX_OPTIONS);
}

interface ItemRow {
  id: string;
  externalId: string;
  key: string | null;
  title: string;
  /** Null: the list carries no description (fetched on demand, Amendment 2). */
  description: string | null;
  descriptionTruncated: boolean;
  status: string | null;
  url: string | null;
  labels: string[];
  assignee: string | null;
  externalUpdatedAt: string | null;
}

function itemRow(item: ExternalItemInput, withDescription: boolean): ItemRow | null {
  const externalId = externalIdOf(item.externalId);
  if (externalId === null) return null;
  const description = withDescription ? clip(item.description ?? '', INTEGRATION_LIMITS.itemDescriptionMax) : null;
  const labels = [...new Set(item.labels.flatMap((label) => lineOrNull(label, LABEL_MAX) ?? []))].slice(0, LABELS_MAX);
  return {
    id: uuidv7(),
    externalId,
    key: lineOrNull(item.key, 100),
    title: lineOrNull(item.title, INTEGRATION_LIMITS.itemTitleMax) ?? 'Untitled',
    description: description?.text ?? null,
    descriptionTruncated: description?.truncated ?? false,
    status: lineOrNull(item.status, STATUS_MAX),
    url: httpsUrlOrNull(item.url),
    labels,
    assignee: lineOrNull(item.assignee, ASSIGNEE_MAX),
    externalUpdatedAt: item.externalUpdatedAt?.toISOString() ?? null,
  };
}

/**
 * REQ-18: pages of the board's items until done or 1,000; upserted; items not seen are marked removed only when the
 * sync completed under the cap; `ok`, or `partial` when entries were skipped or the cap was hit.
 */
async function syncItems(ctx: IntegrationsContext, run: JobRun, conn: McpConnection, adapter: BoardAdapter, boardId: string): Promise<JobResult> {
  const board = await ctx.prisma.externalBoard.findFirst({ where: { id: boardId, connectionId: conn.id, organizationId: conn.organizationId } });
  if (!board) return { outcome: 'board_missing' };
  if (board.syncStatus !== 'syncing') await ctx.prisma.externalBoard.updateMany({ where: { id: board.id }, data: { syncStatus: 'syncing' } });

  const cap = INTEGRATION_LIMITS.itemsPerBoardSync;
  const rows = new Map<string, ItemRow>();
  let skipped = 0;
  let capped = false;
  await withConnectionSession(ctx, conn, async (session) => {
    let cursor: string | null = null;
    for (let page = 0; page < MAX_ITEM_PAGES; page++) {
      assertLive(run);
      const result = await adapter.listItems(session, { externalId: board.externalId, url: board.url }, cursor);
      skipped += result.skipped;
      for (const item of result.items) {
        const row = itemRow(item, adapter.listIncludesDescriptions);
        if (row === null) {
          skipped++;
          continue;
        }
        if (rows.has(row.externalId)) continue;
        if (rows.size >= cap) {
          capped = true;
          break;
        }
        rows.set(row.externalId, row);
      }
      if (capped || result.next === null) return;
      if (rows.size >= cap) {
        capped = true;
        return;
      }
      cursor = result.next;
    }
    // A server still paging after MAX_ITEM_PAGES: what was read is kept, nothing is marked removed.
    capped = true;
  }, { signal: run.signal });
  assertLive(run);

  const now = new Date();
  const items = [...rows.values()];
  return ctx.prisma.$transaction(async (tx) => {
    const row = await lockForWrite(tx, run, conn.credentialRevision);
    if (!row) {
      // Disabled meanwhile: the snapshot stays as it was, and so does its status.
      await tx.externalBoard.updateMany({ where: { id: board.id, syncStatus: 'syncing' }, data: { syncStatus: board.syncStatus === 'syncing' ? 'never' : board.syncStatus } });
      return { outcome: 'gone' };
    }
    const current = await tx.externalBoard.findFirst({ where: { id: board.id, connectionId: row.id }, select: { id: true } });
    if (!current) return { outcome: 'board_missing' };
    if (items.length > 0) await upsertItems(tx, board, items, now);
    let removed = 0;
    if (!capped) {
      removed = await tx.$executeRaw`
        UPDATE "ExternalItem" SET "removedAt" = ${now}
        WHERE "boardId" = ${board.id}::uuid AND "removedAt" IS NULL AND "syncedAt" < ${now}`;
    }
    // F2: tombstones older than 30 days go (bounded by TOMBSTONE_PURGE_MAX). An import that named one keeps its own
    // snapshot: ProjectImportItem.externalItemId is set to null (ON DELETE SET NULL).
    const purged = await tx.$executeRaw`
      DELETE FROM "ExternalItem" WHERE id IN (
        SELECT id FROM "ExternalItem"
        WHERE "boardId" = ${board.id}::uuid AND "removedAt" < ${new Date(now.getTime() - TOMBSTONE_RETENTION_MS)}
        LIMIT ${TOMBSTONE_PURGE_MAX})`;
    const itemCount = await tx.externalItem.count({ where: { boardId: board.id, removedAt: null } });
    const details = [skipped > 0 ? `${skipped} ${skipped === 1 ? 'entry' : 'entries'} skipped` : null, capped ? `Showing the ${cap.toLocaleString('en-US')} most recently updated` : null].filter(
      (part): part is string => part !== null,
    );
    await tx.externalBoard.update({
      where: { id: board.id },
      data: { itemCount, syncStatus: details.length > 0 ? 'partial' : 'ok', syncDetail: details.length > 0 ? details.join('; ') : null, lastSyncedAt: now },
    });
    return { outcome: details.length > 0 ? 'partial' : 'ok', counts: { items: items.length, removed, purged, skipped, itemCount } };
  }, ITEM_TX_OPTIONS);
}

type Tx = Parameters<Parameters<IntegrationsContext['prisma']['$transaction']>[0]>[0];

/**
 * One statement for the whole page set. A list-level sync never overwrites a description fetched on demand, but an item
 * whose source changed since loses its "details fetched" mark, so the next import fetches them again.
 */
async function upsertItems(tx: Tx, board: ExternalBoard, items: ItemRow[], now: Date): Promise<void> {
  const json = JSON.stringify(items);
  await tx.$executeRaw`
    INSERT INTO "ExternalItem" (id, "organizationId", "boardId", "externalId", key, title, description, "descriptionTruncated",
      "detailsFetchedAt", "detailsFailed", status, url, labels, assignee, "externalUpdatedAt", "syncedAt", "removedAt")
    SELECT x.id, ${board.organizationId}::uuid, ${board.id}::uuid, x."externalId", x.key, x.title, COALESCE(x.description, ''),
      x."descriptionTruncated", CASE WHEN x.description IS NULL THEN NULL ELSE ${now}::timestamptz END, false, x.status, x.url,
      ARRAY(SELECT jsonb_array_elements_text(x.labels)), x.assignee, x."externalUpdatedAt", ${now}, NULL
    FROM jsonb_to_recordset(${json}::jsonb) AS x(id uuid, "externalId" text, key text, title text, description text,
      "descriptionTruncated" boolean, status text, url text, labels jsonb, assignee text, "externalUpdatedAt" timestamptz)
    ON CONFLICT ("boardId", "externalId") DO UPDATE SET
      key = EXCLUDED.key, title = EXCLUDED.title, status = EXCLUDED.status, url = EXCLUDED.url, labels = EXCLUDED.labels,
      assignee = EXCLUDED.assignee, "syncedAt" = EXCLUDED."syncedAt", "removedAt" = NULL,
      description = CASE WHEN EXCLUDED."detailsFetchedAt" IS NOT NULL THEN EXCLUDED.description ELSE "ExternalItem".description END,
      "descriptionTruncated" = CASE WHEN EXCLUDED."detailsFetchedAt" IS NOT NULL THEN EXCLUDED."descriptionTruncated" ELSE "ExternalItem"."descriptionTruncated" END,
      "detailsFetchedAt" = CASE
        WHEN EXCLUDED."detailsFetchedAt" IS NOT NULL THEN EXCLUDED."detailsFetchedAt"
        WHEN "ExternalItem"."externalUpdatedAt" IS DISTINCT FROM EXCLUDED."externalUpdatedAt" THEN NULL
        ELSE "ExternalItem"."detailsFetchedAt" END,
      "detailsFailed" = CASE
        WHEN EXCLUDED."detailsFetchedAt" IS NOT NULL OR "ExternalItem"."externalUpdatedAt" IS DISTINCT FROM EXCLUDED."externalUpdatedAt" THEN false
        ELSE "ExternalItem"."detailsFailed" END,
      "externalUpdatedAt" = EXCLUDED."externalUpdatedAt"`;
}

// ---------------------------------------------------------------------------------------------------------------------
// item_details

const DETAILS_PER_REQUEST = INTEGRATION_LIMITS.importMaxItems;

/**
 * Amendment 2: descriptions of the items an admin selected (≤ 50), through the adapter's getItemDetails. An item whose
 * details cannot be read is marked failed (it imports without a description); the board's `detailsFetchedAt` announces
 * the result. A disabled connection or a provider without an adapter is not contacted: the items are marked failed.
 */
export async function runItemDetails(ctx: IntegrationsContext, run: JobRun): Promise<JobResult> {
  const job = run.claimed.job;
  if (job.kind !== 'item_details') throw new Error('Not an item details job');
  const conn = await loadConnection(ctx, run);
  if (!conn) return { outcome: 'missing' };
  const request = await ctx.prisma.externalItemDetailRequest.findFirst({
    where: { id: job.requestId, boardId: job.boardId, connectionId: conn.id, organizationId: conn.organizationId },
    select: { itemIds: true },
  });
  if (!request) return { outcome: 'request_missing' };
  const items = await ctx.prisma.externalItem.findMany({
    where: { id: { in: request.itemIds.slice(0, DETAILS_PER_REQUEST) }, boardId: job.boardId, organizationId: conn.organizationId },
    select: { id: true, externalId: true, detailsFetchedAt: true, detailsFailed: true },
  });
  const pending = items.filter((item) => item.detailsFetchedAt === null || item.detailsFailed);
  const adapter = adapterOf(ctx, conn);
  if (pending.length === 0) {
    await markBoardDetails(ctx, conn, job.boardId);
    return { outcome: 'already_fetched' };
  }
  if (!usable(conn) || !adapter) {
    await markDetailsFailed(ctx, run, pending.map((item) => item.id));
    return { outcome: 'not_contacted', counts: { failed: pending.length } };
  }
  if (!adapter.getItemDetails) {
    // The list call carries descriptions: what the last sync stored is the description.
    await ctx.prisma.$transaction(async (tx) => {
      await tx.externalItem.updateMany({ where: { id: { in: pending.map((item) => item.id) }, boardId: job.boardId }, data: { detailsFetchedAt: new Date(), detailsFailed: false } });
      await tx.externalBoard.updateMany({ where: { id: job.boardId, connectionId: conn.id }, data: { detailsFetchedAt: new Date() } });
    }, TX_OPTIONS);
    return { outcome: 'from_list', counts: { items: pending.length } };
  }
  const getItemDetails = adapter.getItemDetails.bind(adapter);
  const details = await withConnectionSession(ctx, conn, (session) => getItemDetails(session, pending.map((item) => item.externalId)), { signal: run.signal });
  assertLive(run);
  const now = new Date();
  return ctx.prisma.$transaction(async (tx) => {
    const row = await lockForWrite(tx, run, conn.credentialRevision);
    if (!row) return { outcome: 'gone' };
    let fetched = 0;
    for (const item of pending) {
      const found = details.get(item.externalId) ?? null;
      if (found) {
        const description = clip(found.description, INTEGRATION_LIMITS.itemDescriptionMax);
        await tx.externalItem.update({ where: { id: item.id }, data: { description: description.text, descriptionTruncated: description.truncated, detailsFetchedAt: now, detailsFailed: false } });
        fetched++;
      } else {
        await tx.externalItem.update({ where: { id: item.id }, data: { detailsFetchedAt: now, detailsFailed: true } });
      }
    }
    await tx.externalBoard.updateMany({ where: { id: job.boardId, connectionId: row.id }, data: { detailsFetchedAt: now } });
    return { outcome: 'details', counts: { fetched, failed: pending.length - fetched } };
  }, TX_OPTIONS);
}

async function markBoardDetails(ctx: IntegrationsContext, conn: McpConnection, boardId: string): Promise<void> {
  await ctx.prisma.externalBoard.updateMany({ where: { id: boardId, connectionId: conn.id, organizationId: conn.organizationId }, data: { detailsFetchedAt: new Date() } });
}

/** Items still without details are marked failed, so the import can go ahead without their descriptions (UX §18). */
async function markDetailsFailed(ctx: IntegrationsContext, run: JobRun, itemIds: string[] | null): Promise<void> {
  const job = run.claimed.job;
  if (job.kind !== 'item_details') return;
  const now = new Date();
  await ctx.prisma.$transaction(async (tx) => {
    let ids = itemIds;
    if (ids === null) {
      const request = await tx.externalItemDetailRequest.findFirst({ where: { id: job.requestId, organizationId: run.claimed.organizationId }, select: { itemIds: true } });
      ids = request?.itemIds ?? [];
    }
    await tx.externalItem.updateMany({
      where: { id: { in: ids }, boardId: job.boardId, organizationId: run.claimed.organizationId, OR: [{ detailsFetchedAt: null }, { detailsFailed: true }] },
      data: { detailsFetchedAt: now, detailsFailed: true },
    });
    await tx.externalBoard.updateMany({ where: { id: job.boardId, organizationId: run.claimed.organizationId }, data: { detailsFetchedAt: now } });
  }, TX_OPTIONS);
}

// ---------------------------------------------------------------------------------------------------------------------
// Terminal failures of board jobs

/**
 * After a board job failed for good: the board shows `error` with the code (discovery: the connection does), the
 * selected items of a details request are marked failed, and a credential failure also fails the connection.
 */
export async function failBoardJob(ctx: IntegrationsContext, run: JobRun, code: McpStatusDetail): Promise<void> {
  const job = run.claimed.job;
  if (job.kind === 'board_sync' && job.boardId !== null) {
    await ctx.prisma.externalBoard.updateMany({
      where: { id: job.boardId, connectionId: job.connectionId, organizationId: run.claimed.organizationId },
      data: { syncStatus: 'error', syncDetail: code },
    });
  }
  if (job.kind === 'item_details') await markDetailsFailed(ctx, run, null);
  if (CREDENTIAL_CODES.has(code) || (job.kind === 'board_sync' && job.boardId === null)) await failConnection(ctx, run, code);
}
