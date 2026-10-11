import type { Prisma } from '@aico/database';
import {
  type ExternalBoard,
  type ExternalItem,
  hasAtLeastRole,
  INTEGRATION_LIMITS,
  type McpConnection,
  type McpConnectionDetail,
  MCP_STATUS_DETAIL_TEXT,
  MCP_STATUS_DETAILS,
  type McpStatusDetail,
  type McpToolDetail,
  type McpToolSummary,
} from '@aico/shared';
import type { OrgContext } from '../../plugins/auth.ts';

/**
 * DTOs of MCP connections, tools, boards and items (ADR 0019). Every read goes through an explicit `select` that never
 * names a sealed column (`secret*` but `secretLast4`/`secretKeyVersion`, `pending*`, `oauthCode*`), `oauthStateHash`
 * or `oauthMetadata`, so no secret can reach a response (REQ-36). `secretKeyVersion` only answers "is there a secret":
 * a sealed value is four columns, all set or all null (CHECK).
 */

const userRef = { select: { id: true, name: true } } as const;

export const connectionSelect = {
  id: true,
  name: true,
  url: true,
  authType: true,
  status: true,
  statusCode: true,
  boardProvider: true,
  boardProviderSetByAdmin: true,
  secretKeyVersion: true,
  secretLast4: true,
  serverName: true,
  serverVersion: true,
  toolsTruncated: true,
  lastCheckedAt: true,
  createdAt: true,
  updatedAt: true,
  _count: { select: { tools: true, boards: true } },
} as const satisfies Prisma.McpConnectionSelect;

export const connectionDetailSelect = {
  ...connectionSelect,
  authorizeUrl: true,
  oauthClientId: true,
  oauthStateExpiresAt: true,
  oauthStartedById: true,
  oauthStartedBy: userRef,
  createdBy: userRef,
} as const satisfies Prisma.McpConnectionSelect;

/** Column names that hold or derive from a secret: never selected by an API read (asserted by a test). */
export const SECRET_COLUMNS = [
  'secretCiphertext',
  'secretIv',
  'secretTag',
  'pendingCiphertext',
  'pendingIv',
  'pendingTag',
  'pendingKeyVersion',
  'oauthCodeCiphertext',
  'oauthCodeIv',
  'oauthCodeTag',
  'oauthCodeKeyVersion',
  'oauthStateHash',
  'oauthMetadata',
] as const;

export const toolSummarySelect = {
  id: true,
  name: true,
  title: true,
  description: true,
  readOnlyHint: true,
  destructiveHint: true,
} as const satisfies Prisma.McpToolSelect;

export const boardSelect = {
  id: true,
  connectionId: true,
  name: true,
  path: true,
  url: true,
  itemCount: true,
  syncStatus: true,
  syncDetail: true,
  lastSyncedAt: true,
} as const satisfies Prisma.ExternalBoardSelect;

type ConnectionRow = Prisma.McpConnectionGetPayload<{ select: typeof connectionSelect }>;
type ConnectionDetailRow = Prisma.McpConnectionGetPayload<{ select: typeof connectionDetailSelect }>;
type ToolSummaryRow = Prisma.McpToolGetPayload<{ select: typeof toolSummarySelect }>;
type BoardRow = Prisma.ExternalBoardGetPayload<{ select: typeof boardSelect }>;

const isManager = (ctx: Pick<OrgContext, 'role'>) => hasAtLeastRole(ctx.role, 'ADMIN');

/** The URL's host (with a non-default port): what every role sees; the full URL is ADMIN+ only (C-24). */
export function hostOf(url: string): string {
  return URL.canParse(url) ? new URL(url).host : '';
}

function statusCodeOf(value: string | null): McpStatusDetail | null {
  return value !== null && (MCP_STATUS_DETAILS as readonly string[]).includes(value) ? (value as McpStatusDetail) : null;
}

export function toConnectionDto(row: ConnectionRow, ctx: Pick<OrgContext, 'role'>): McpConnection {
  const statusCode = statusCodeOf(row.statusCode);
  return {
    id: row.id,
    name: row.name,
    url: isManager(ctx) ? row.url : null,
    host: hostOf(row.url),
    authType: row.authType,
    status: row.status,
    statusCode,
    statusDetail: statusCode ? MCP_STATUS_DETAIL_TEXT[statusCode] : null,
    boardProvider: row.boardProvider,
    boardProviderSetByAdmin: row.boardProviderSetByAdmin,
    toolCount: row._count.tools,
    toolsTruncated: row.toolsTruncated,
    boardCount: row._count.boards,
    hasSecret: row.secretKeyVersion !== null,
    // S4: a hint about the stored token is for Owner/Admin only (who can replace it); Viewers see that one exists.
    secretLast4: row.authType === 'bearer' && isManager(ctx) ? row.secretLast4 : null,
    serverName: row.serverName,
    serverVersion: row.serverVersion,
    lastCheckedAt: row.lastCheckedAt?.toISOString() ?? null,
    createdAt: row.createdAt.toISOString(),
    updatedAt: row.updatedAt.toISOString(),
  };
}

export function toToolSummary(row: ToolSummaryRow): McpToolSummary {
  return {
    id: row.id,
    name: row.name,
    title: row.title,
    description: row.description === null ? null : row.description.slice(0, INTEGRATION_LIMITS.toolDescriptionPreviewMax),
    readOnlyHint: row.readOnlyHint,
    destructiveHint: row.destructiveHint,
  };
}

export function toToolDetail(
  row: ToolSummaryRow & { inputSchema: Prisma.JsonValue; discoveredAt: Date },
): McpToolDetail {
  const schema = row.inputSchema;
  return {
    ...toToolSummary(row),
    description: row.description,
    inputSchema: typeof schema === 'object' && schema !== null && !Array.isArray(schema) ? (schema as Record<string, unknown>) : {},
    discoveredAt: row.discoveredAt.toISOString(),
  };
}

export function toBoardDto(row: BoardRow): ExternalBoard {
  return {
    id: row.id,
    connectionId: row.connectionId,
    name: row.name,
    path: row.path,
    url: row.url,
    itemCount: row.itemCount,
    syncStatus: row.syncStatus,
    syncDetail: row.syncDetail,
    lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
  };
}

/**
 * The connection detail (C-30: tool summaries only). Sign-in fields follow REQ-39/C-33 and UX §18: `authorizeUrl`
 * (it carries `state`) and `oauthStateExpiresAt` only for the admin who started sign-in, the link only while unexpired;
 * `oauthStartedBy`, `oauthClientId` and `createdBy` for Owner/Admin only.
 */
export function toConnectionDetailDto(
  row: ConnectionDetailRow,
  ctx: Pick<OrgContext, 'role' | 'userId'>,
  tools: ToolSummaryRow[],
  boards: BoardRow[],
  now: Date,
): McpConnectionDetail {
  const pending = row.status === 'pending_auth';
  const initiator = pending && row.oauthStartedById !== null && row.oauthStartedById === ctx.userId && isManager(ctx);
  const unexpired = row.oauthStateExpiresAt !== null && row.oauthStateExpiresAt.getTime() > now.getTime();
  return {
    ...toConnectionDto(row, ctx),
    tools: tools.map(toToolSummary),
    boards: boards.map(toBoardDto),
    authorizeUrl: initiator && unexpired ? row.authorizeUrl : null,
    oauthStartedBy: pending && isManager(ctx) ? row.oauthStartedBy : null,
    oauthStateExpiresAt: initiator ? (row.oauthStateExpiresAt?.toISOString() ?? null) : null,
    oauthClientId: isManager(ctx) && row.authType === 'oauth' ? row.oauthClientId : null,
    createdBy: isManager(ctx) ? row.createdBy : null,
  };
}

export interface ItemRow {
  id: string;
  key: string | null;
  title: string;
  description: string;
  descriptionTruncated: boolean;
  detailsFetchedAt: Date | null;
  detailsFailed: boolean;
  status: string | null;
  url: string | null;
  labels: string[];
  assignee: string | null;
  externalUpdatedAt: Date | null;
  removedAt: Date | null;
}

export function toItemDto(row: ItemRow): ExternalItem {
  return {
    id: row.id,
    key: row.key,
    title: row.title,
    description: row.description,
    descriptionTruncated: row.descriptionTruncated,
    detailsFetched: row.detailsFetchedAt !== null,
    detailsFailed: row.detailsFailed,
    status: row.status,
    url: row.url,
    labels: row.labels,
    assignee: row.assignee,
    externalUpdatedAt: row.externalUpdatedAt?.toISOString() ?? null,
    removed: row.removedAt !== null,
  };
}
