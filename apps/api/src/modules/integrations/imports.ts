import type { Prisma, PrismaClient } from '@aico/database';
import {
  AUDIT_ACTIONS,
  BOARD_PROVIDER_META,
  type BoardProvider,
  type CreateImportBody,
  type ImportPreviewResponse,
  type PreviewImportBody,
  type ProjectDetail,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { notFound } from '../../lib/errors.ts';
import { lockMcpConnection, lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { createProjectInTx, loadDetail } from '../projects/service.ts';
import { itemsNotFound } from './boards.ts';
import { buildImportBrief, type BuiltBrief } from './brief.ts';
import { refusal, sha256Hex } from './common.ts';

/**
 * Import (ADR 0019, REQ-27–31): a selection of 1–50 tickets of one board becomes one new project through
 * `createProjectInTx` (the same checks and writes as POST /projects), plus its provenance, in one transaction.
 * Gate order (analysis section 6): board → provider → items → details → brief size → CEO agent → open-project cap.
 */

type Tx = Prisma.TransactionClient;

interface Selection {
  board: { id: string; name: string; externalId: string; connectionId: string; connectionName: string; provider: BoardProvider };
  items: { id: string; key: string | null; title: string; url: string | null }[];
  built: BuiltBrief;
}

/** Loads and checks the selection and builds the brief (no writes). */
async function loadSelection(db: Tx | PrismaClient, ctx: OrgContext, body: PreviewImportBody): Promise<Selection> {
  const board = await db.externalBoard.findFirst({
    where: { id: body.boardId, organizationId: ctx.organizationId },
    select: { id: true, name: true, externalId: true, connectionId: true, connection: { select: { name: true, boardProvider: true } } },
  });
  if (!board) throw notFound('Board');
  const provider = board.connection.boardProvider;
  if (provider === 'none') throw refusal(409, 'no_board_provider', 'This server is not a task board this platform imports from.');
  const rows = await db.externalItem.findMany({
    where: { id: { in: body.itemIds }, boardId: board.id, organizationId: ctx.organizationId, removedAt: null },
    select: { id: true, key: true, title: true, url: true, status: true, labels: true, description: true, descriptionTruncated: true, detailsFetchedAt: true },
  });
  const byId = new Map(rows.map((row) => [row.id, row]));
  // Selection order, not database order (REQ-30).
  const items = body.itemIds.flatMap((id) => {
    const row = byId.get(id);
    return row ? [row] : [];
  });
  // Gone, removed, or not this board's: only the caller's own ids are echoed (selection order).
  if (items.length !== body.itemIds.length) throw itemsNotFound(body.itemIds.filter((id) => !byId.has(id)));
  const pending = items.filter((item) => item.detailsFetchedAt === null);
  if (pending.length > 0) {
    throw refusal(409, 'details_pending', 'Ticket details are still loading. Try again when they have arrived.', {
      pendingCount: pending.length,
      pendingItemIds: pending.map((item) => item.id),
    });
  }
  const built = buildImportBrief({
    providerLabel: BOARD_PROVIDER_META[provider].label,
    boardName: board.name,
    note: body.note ?? null,
    items: items.map((item) => ({
      key: item.key,
      title: item.title,
      url: item.url,
      status: item.status,
      labels: item.labels,
      description: item.description,
      descriptionTruncated: item.descriptionTruncated,
    })),
  });
  return {
    board: { id: board.id, name: board.name, externalId: board.externalId, connectionId: board.connectionId, connectionName: board.connection.name, provider },
    items: items.map((item) => ({ id: item.id, key: item.key, title: item.title, url: item.url })),
    built,
  };
}

/** POST /imports/preview: the brief POST /imports would store, its length and whether clipping was needed. No writes. */
export async function previewImport(prisma: PrismaClient, ctx: OrgContext, body: PreviewImportBody): Promise<ImportPreviewResponse> {
  const { built } = await loadSelection(prisma, ctx, body);
  return { brief: built.brief, length: built.length, max: built.max, tooLarge: built.tooLarge, clippedCount: built.clippedCount };
}

/** REQ-28: the canonical request a key stands for (selection order matters; the note is already trimmed). */
const requestHashOf = (body: CreateImportBody) =>
  sha256Hex(JSON.stringify({ boardId: body.boardId, itemIds: body.itemIds, note: body.note ?? null, projectName: body.projectName }));

/**
 * POST /imports: 201 with the new project, or 200 with the project an earlier request with the same key and body
 * created. The organization lock is taken before the key lookup (C-7), so concurrent duplicates serialize and the
 * second one finds the first one's import; the same key with another body is 409 `idempotency_key_reused`.
 */
export async function createImport(
  prisma: PrismaClient,
  ctx: OrgContext,
  body: CreateImportBody,
  ip: string | null,
): Promise<{ status: 200 | 201; project: ProjectDetail }> {
  const requestHash = requestHashOf(body);
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const existing = await tx.projectImport.findUnique({
      where: { organizationId_idempotencyKey: { organizationId: ctx.organizationId, idempotencyKey: body.idempotencyKey } },
      select: { projectId: true, requestHash: true },
    });
    if (existing) {
      if (existing.requestHash !== requestHash) {
        throw refusal(409, 'idempotency_key_reused', 'This request changed after it was first sent. Send it again to create the project.');
      }
      return { status: 200, project: await loadDetail(tx, ctx, existing.projectId) };
    }
    // Organization, then connection (the documented lock order): board discovery deletes a board (and its items)
    // under this connection lock, so the selection read below stays valid until the import's rows are written.
    const located = await tx.externalBoard.findFirst({ where: { id: body.boardId, organizationId: ctx.organizationId }, select: { connectionId: true } });
    if (!located || !(await lockMcpConnection(tx, ctx.organizationId, located.connectionId))) throw notFound('Board');
    const { board, items, built } = await loadSelection(tx, ctx, body);
    if (built.tooLarge) {
      throw refusal(
        400,
        'brief_too_large',
        `The task titles and the note alone come to ${built.length} characters, over the ${built.max} limit. Remove some tasks or shorten the note.`,
        { length: built.length, max: built.max },
      );
    }
    const { projectId } = await createProjectInTx(tx, ctx, { name: body.projectName, brief: built.brief }, ip);
    const imported = await tx.projectImport.create({
      data: {
        organizationId: ctx.organizationId,
        projectId,
        connectionId: board.connectionId,
        provider: board.provider,
        connectionName: board.connectionName,
        boardName: board.name,
        boardExternalId: board.externalId,
        importedById: ctx.userId,
        idempotencyKey: body.idempotencyKey,
        requestHash,
        // The items take the organization from their import (composite foreign key).
        items: { create: items.map((item, index) => ({ position: index + 1, externalItemId: item.id, key: item.key, title: item.title, url: item.url })) },
      },
      select: { id: true },
    });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.PROJECT_IMPORTED,
      targetType: 'project',
      targetId: projectId,
      metadata: {
        importId: imported.id,
        projectId,
        projectName: body.projectName,
        connectionId: board.connectionId,
        boardId: board.id,
        provider: board.provider,
        itemCount: items.length,
      },
      ip,
    });
    return { status: 201, project: await loadDetail(tx, ctx, projectId) };
  });
}
