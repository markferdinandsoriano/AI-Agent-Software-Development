import { z } from 'zod';
import { hasDefinedValue, hasNoNullCharacters, isoDateTimeSchema, NULL_CHARACTER_MESSAGE, nameSchema } from './schemas/common.ts';
import { BOARD_PROVIDERS } from './schemas/project-source.ts';
import { PROJECT_BRIEF_MAX_LENGTH, PROJECT_NAME_MAX_LENGTH } from './schemas/projects.ts';

export { BOARD_PROVIDERS, type BoardProvider, projectSourceItemSchema, projectSourceSchema, type ProjectSource } from './schemas/project-source.ts';

/**
 * MCP connections and task board import (ADR 0019; spec 2026-10-11-mcp-board-import-design.md with the corrections of
 * the requirements analysis). Routes under /api/v1: `/mcp-connections`, `/external-boards`, `/imports`.
 * No DTO carries a secret: the web sees `hasSecret` and `secretLast4` only (REQ-36).
 */

export const MCP_AUTH_TYPES = ['bearer', 'oauth'] as const;
export type McpAuthType = (typeof MCP_AUTH_TYPES)[number];

export const MCP_CONNECTION_STATUSES = ['pending_auth', 'connecting', 'connected', 'error', 'disabled'] as const;
export type McpConnectionStatus = (typeof MCP_CONNECTION_STATUSES)[number];

/** REQ-18: `never` → `syncing` → `ok` | `partial` | `error`. */
export const BOARD_SYNC_STATUSES = ['never', 'syncing', 'ok', 'partial', 'error'] as const;
export type BoardSyncStatus = (typeof BOARD_SYNC_STATUSES)[number];

/**
 * Why a connection is in `error` (REQ-6): the machine code, stored in `McpConnection.statusCode` and returned as
 * `statusCode`; `statusDetail` is its fixed sentence (MCP_STATUS_DETAIL_TEXT), never text from the server.
 */
export const MCP_STATUS_DETAILS = [
  'auth_rejected',
  'auth_expired',
  'oauth_denied',
  'unreachable',
  'timeout',
  'blocked_address',
  'protocol_error',
  'too_large',
  'key_unavailable',
] as const;
export type McpStatusDetail = (typeof MCP_STATUS_DETAILS)[number];

export const MCP_STATUS_DETAIL_TEXT: Record<McpStatusDetail, string> = {
  auth_rejected: 'The server rejected the credentials.',
  auth_expired: 'The sign-in expired and could not be renewed. Sign in again.',
  oauth_denied: 'Sign-in was cancelled or denied at the provider.',
  unreachable: 'The server could not be reached.',
  timeout: 'The server did not answer in time.',
  blocked_address: 'The server address is not allowed (private or local network, or a redirect elsewhere).',
  protocol_error: 'The server did not answer as an MCP server.',
  too_large: 'The server sent a response that is too large.',
  key_unavailable: 'The stored credential cannot be read with the current encryption key. Replace the token or sign in again.',
};

/**
 * Limits of the integrations contract. Several mirror the database CHECK constraints of the MCP migration (names,
 * URLs, item fields). The limits of what a tool sync stores (tools per connection, tool description length, input
 * schema bytes) are not here: `MCP_LIMITS` in `@aico/mcp-client` is their single source, applied by the worker.
 */
export const INTEGRATION_LIMITS = {
  connectionsPerOrg: 20,
  connectionNameMax: 60,
  urlMax: 2_000,
  tokenMin: 8,
  tokenMax: 4_000,
  oauthClientIdMax: 500,
  oauthClientSecretMax: 4_000,
  /** OAuth callback fields (sizes far above real values, far below abuse). */
  oauthStateMax: 1_024,
  oauthCodeMax: 4_096,
  oauthErrorMax: 200,
  oauthStateTtlMs: 10 * 60_000,
  /** Tool descriptions in the connection detail are clipped to this (C-30); the tool route returns the full text. */
  toolDescriptionPreviewMax: 300,
  boardsPerConnection: 50,
  itemsPerBoardSync: 1_000,
  itemsPageSize: 50,
  /** Item descriptions in the item list are clipped to this (F3); preview and import read the full stored text. */
  itemDescriptionListMax: 300,
  /** Distinct statuses returned for the item filter. */
  itemStatusesMax: 100,
  itemTitleMax: 500,
  itemDescriptionMax: 20_000,
  itemSearchMax: 200,
  importMaxItems: 50,
  importNoteMax: 4_000,
  /** C-2: the same cap as a hand-written brief (characters). */
  briefMaxChars: PROJECT_BRIEF_MAX_LENGTH,
  /** The picker refreshes a board (ADMIN+, through the sync mutation) when its last sync is older than this. */
  staleBoardMs: 15 * 60_000,
} as const;

export interface BoardProviderMeta {
  label: string;
  /** The hosted MCP server's URL used by the Add server presets. */
  presetUrl: string | null;
  /**
   * False while no recorded responses pin the adapter (REQ-21): the preset is labelled "Import not yet supported"
   * and detection never selects the provider.
   */
  importSupported: boolean;
}

export const BOARD_PROVIDER_META: Record<(typeof BOARD_PROVIDERS)[number], BoardProviderMeta> = {
  clickup: { label: 'ClickUp', presetUrl: 'https://mcp.clickup.com/mcp', importSupported: true },
  linear: { label: 'Linear', presetUrl: 'https://mcp.linear.app/mcp', importSupported: false },
  jira: { label: 'Jira (Atlassian)', presetUrl: 'https://mcp.atlassian.com/v1/mcp', importSupported: false },
  github_issues: { label: 'GitHub Issues', presetUrl: 'https://api.githubcopilot.com/mcp/', importSupported: false },
  none: { label: 'Tools only', presetUrl: null, importSupported: false },
};

/**
 * The tools each board adapter needs (REQ-11, REQ-17): detection selects a provider when all are listed, and an admin
 * may override the provider only to one whose tools the connection lists (409 `provider_tools_missing` otherwise).
 * ClickUp's are pinned by the recorded fixtures (apps/worker/src/boards/__fixtures__/clickup); the others follow the
 * spec's table until recorded (their `importSupported` is false, so neither detection nor an override selects them).
 */
export const BOARD_PROVIDER_REQUIRED_TOOLS: Record<Exclude<(typeof BOARD_PROVIDERS)[number], 'none'>, readonly string[]> = {
  clickup: ['clickup_get_workspace_hierarchy', 'clickup_filter_tasks', 'clickup_get_task'],
  linear: ['list_teams', 'list_issues'],
  jira: ['getAccessibleAtlassianResources', 'getVisibleJiraProjects', 'searchJiraIssuesUsingJql'],
  github_issues: ['get_me', 'search_repositories', 'list_issues'],
};

/**
 * `details.reason` of integration errors (C-3), on existing codes: 409 CONFLICT (`connection_limit`, `name_taken`,
 * `connection_disabled`, `provider_tools_missing`, `idempotency_key_reused`, `no_board_provider`, `details_pending`,
 * `not_oauth`), 404 NOT_FOUND (`items_not_found` with `missingCount`, `missingItemIds`), 400 VALIDATION_FAILED
 * (`brief_too_large` with `length`, `max`; `not_bearer`: a token sent for an OAuth connection, AC-15), 400 BAD_REQUEST (`oauth_callback_invalid`, generic message), 503
 * SERVICE_UNAVAILABLE (`credential_key_missing`).
 */
export const INTEGRATION_ERROR_REASONS = [
  'connection_limit',
  'name_taken',
  'connection_disabled',
  'provider_tools_missing',
  'idempotency_key_reused',
  'no_board_provider',
  'details_pending',
  'not_oauth',
  'not_bearer',
  'items_not_found',
  'brief_too_large',
  'oauth_callback_invalid',
  'credential_key_missing',
] as const;
export type IntegrationErrorReason = (typeof INTEGRATION_ERROR_REASONS)[number];

/** Strings that become HTTP header values or URL parameters: visible ASCII only (no spaces, CR, LF or NUL). */
const VISIBLE_ASCII = /^[\x21-\x7e]+$/;

/**
 * A remote MCP server URL: https only, no credentials, no fragment, at most 2,000 characters. Normalized (lower-case
 * scheme and host, no default port) by the URL parser. Address checks (private ranges, DNS) are the worker's (REQ-38).
 */
export const mcpUrlSchema = z
  .string()
  .trim()
  .max(INTEGRATION_LIMITS.urlMax, `Must be at most ${INTEGRATION_LIMITS.urlMax} characters`)
  .refine((value) => {
    if (value.includes('#') || !URL.canParse(value)) return false;
    const url = new URL(value);
    return url.protocol === 'https:' && url.username === '' && url.password === '' && url.hostname !== '';
  }, 'Use an https URL without a user name, password or fragment')
  .transform((value) => new URL(value).href)
  .pipe(z.string().max(INTEGRATION_LIMITS.urlMax, `Must be at most ${INTEGRATION_LIMITS.urlMax} characters`));

const connectionNameSchema = nameSchema(INTEGRATION_LIMITS.connectionNameMax);

export const mcpTokenSchema = z
  .string()
  .trim()
  .min(INTEGRATION_LIMITS.tokenMin, `Must be at least ${INTEGRATION_LIMITS.tokenMin} characters`)
  .max(INTEGRATION_LIMITS.tokenMax, `Must be at most ${INTEGRATION_LIMITS.tokenMax} characters`)
  .regex(VISIBLE_ASCII, 'Use the token exactly as issued (no spaces or line breaks)');

export const createMcpConnectionBodySchema = z.discriminatedUnion('authType', [
  z.strictObject({
    name: connectionNameSchema,
    url: mcpUrlSchema,
    authType: z.literal('bearer'),
    token: mcpTokenSchema,
  }),
  z.strictObject({
    name: connectionNameSchema,
    url: mcpUrlSchema,
    authType: z.literal('oauth'),
    /** A pre-registered client (A-1); without one the worker registers dynamically (RFC 7591). */
    clientId: z.string().trim().min(1).max(INTEGRATION_LIMITS.oauthClientIdMax).regex(VISIBLE_ASCII, 'Use the client id exactly as issued').optional(),
    clientSecret: z.string().trim().min(8).max(INTEGRATION_LIMITS.oauthClientSecretMax).regex(VISIBLE_ASCII, 'Use the client secret exactly as issued').optional(),
  })
    // A secret belongs to a pre-registered client: without the client id the worker would register a new client and
    // the secret would be discarded silently.
    .refine((body) => body.clientSecret === undefined || body.clientId !== undefined, {
      message: 'Enter the client id that goes with this client secret',
      path: ['clientId'],
    }),
]);
export type CreateMcpConnectionBody = z.infer<typeof createMcpConnectionBodySchema>;

/** PATCH: rename, replace the bearer token, override the board provider, enable or disable (REQ-9–11). */
export const updateMcpConnectionBodySchema = z
  .strictObject({
    name: connectionNameSchema.optional(),
    token: mcpTokenSchema.optional(),
    boardProvider: z.enum(BOARD_PROVIDERS).optional(),
    enabled: z.boolean().optional(),
  })
  .refine(hasDefinedValue, 'Nothing to update');
export type UpdateMcpConnectionBody = z.infer<typeof updateMcpConnectionBodySchema>;

/**
 * POST /mcp-connections/oauth/callback (C-4), called server-side by the web route handler with what the authorization
 * server put in the redirect: the state and either the code or an error (e.g. `access_denied`). Response
 * `mcpOauthCallbackResponseSchema`; any mismatch is 400 BAD_REQUEST with a generic message.
 */
export const mcpOauthCallbackBodySchema = z
  .strictObject({
    state: z.string().min(1).max(INTEGRATION_LIMITS.oauthStateMax).regex(VISIBLE_ASCII),
    code: z.string().min(1).max(INTEGRATION_LIMITS.oauthCodeMax).regex(VISIBLE_ASCII).optional(),
    error: z.string().min(1).max(INTEGRATION_LIMITS.oauthErrorMax).regex(VISIBLE_ASCII).optional(),
  })
  .refine((body) => (body.code === undefined) !== (body.error === undefined), 'Exactly one of code or error');
export type McpOauthCallbackBody = z.infer<typeof mcpOauthCallbackBodySchema>;
export const mcpOauthCallbackResponseSchema = z.object({ connectionId: z.uuid() });

export const mcpToolParamsSchema = z.object({ id: z.uuid(), toolId: z.uuid() });

/** A tool as listed in the connection detail: no input schema (C-30), description clipped to 300 characters. */
export const mcpToolSummarySchema = z.object({
  id: z.uuid(),
  name: z.string(),
  title: z.string().nullable(),
  description: z.string().nullable(),
  /** From the tool's annotations; null when the server did not say. */
  readOnlyHint: z.boolean().nullable(),
  destructiveHint: z.boolean().nullable(),
});
export type McpToolSummary = z.infer<typeof mcpToolSummarySchema>;

/** GET /mcp-connections/:id/tools/:toolId: the full description and the input schema. */
export const mcpToolDetailSchema = mcpToolSummarySchema.extend({
  inputSchema: z.record(z.string(), z.unknown()),
  discoveredAt: isoDateTimeSchema,
});
export type McpToolDetail = z.infer<typeof mcpToolDetailSchema>;

export const externalBoardSchema = z.object({
  id: z.uuid(),
  connectionId: z.uuid(),
  name: z.string(),
  /** Breadcrumb, e.g. "Space / Folder". */
  path: z.string().nullable(),
  /** https only, else null. */
  url: z.string().nullable(),
  itemCount: z.number().int().nonnegative(),
  syncStatus: z.enum(BOARD_SYNC_STATUSES),
  /** e.g. "3 entries skipped" or "Showing the 1,000 most recently updated" (partial), or the error text. */
  syncDetail: z.string().nullable(),
  lastSyncedAt: isoDateTimeSchema.nullable(),
});
export type ExternalBoard = z.infer<typeof externalBoardSchema>;

const userRefSchema = z.object({ id: z.uuid(), name: z.string() });

export const mcpConnectionSchema = z.object({
  id: z.uuid(),
  name: z.string(),
  /** The full URL, for ADMIN+ only (it may carry tenant identifiers, C-24); null for Viewers. */
  url: z.string().nullable(),
  host: z.string(),
  authType: z.enum(MCP_AUTH_TYPES),
  status: z.enum(MCP_CONNECTION_STATUSES),
  /** Machine code of an `error` status (UX §1.2 keys copy on it); null otherwise. */
  statusCode: z.enum(MCP_STATUS_DETAILS).nullable(),
  /** The code's fixed sentence (MCP_STATUS_DETAIL_TEXT); null when statusCode is null. */
  statusDetail: z.string().nullable(),
  boardProvider: z.enum(BOARD_PROVIDERS),
  boardProviderSetByAdmin: z.boolean(),
  toolCount: z.number().int().nonnegative(),
  /** The server listed more than 500 tools; the first 500 are stored. */
  toolsTruncated: z.boolean(),
  boardCount: z.number().int().nonnegative(),
  hasSecret: z.boolean(),
  /** Last four characters of a bearer token of at least 8 characters; null otherwise. */
  secretLast4: z.string().nullable(),
  serverName: z.string().nullable(),
  serverVersion: z.string().nullable(),
  lastCheckedAt: isoDateTimeSchema.nullable(),
  createdAt: isoDateTimeSchema,
  updatedAt: isoDateTimeSchema,
});
export type McpConnection = z.infer<typeof mcpConnectionSchema>;

export const mcpConnectionDetailSchema = mcpConnectionSchema.extend({
  tools: z.array(mcpToolSummarySchema),
  boards: z.array(externalBoardSchema),
  /** Only for the admin who started sign-in, while the state is unexpired (C-33); null for everyone else. */
  authorizeUrl: z.string().nullable(),
  /** OAuth sign-in in progress: who started it (Owner/Admin only; null for Viewers and when none is pending). */
  oauthStartedBy: userRefSchema.nullable(),
  /** When the sign-in link expires: only for the admin who started it (UX §5.2); null for everyone else. */
  oauthStateExpiresAt: isoDateTimeSchema.nullable(),
  /** The OAuth client id (registered or pre-registered): Owner/Admin only; null for Viewers and bearer connections. */
  oauthClientId: z.string().nullable(),
  /** Who added the connection: Owner/Admin only; null for Viewers. */
  createdBy: userRefSchema.nullable(),
});
export type McpConnectionDetail = z.infer<typeof mcpConnectionDetailSchema>;

export const mcpConnectionListResponseSchema = z.object({
  items: z.array(mcpConnectionSchema),
  /** False when INTEGRATION_CREDENTIALS_KEY is not set (outside production): adding a server returns 503 (REQ-41). */
  credentialsConfigured: z.boolean(),
});

/** 202 of test, sync, reauthorize and details requests: false when an equal job was already pending (REQ-43). */
export const enqueueResponseSchema = z.object({ enqueued: z.boolean() });
export type EnqueueResponse = z.infer<typeof enqueueResponseSchema>;

export const externalBoardsQuerySchema = z.object({ connectionId: z.uuid() });
export const externalBoardListResponseSchema = z.object({ items: z.array(externalBoardSchema) });

export const externalItemSchema = z.object({
  id: z.uuid(),
  key: z.string().nullable(),
  title: z.string(),
  /** In the item list (GET /external-boards/:id/items): at most `itemDescriptionListMax` (300) characters (F3). */
  description: z.string(),
  /** The description shown is not the whole text: clipped for the list, or by the sync (20,000 characters). */
  descriptionTruncated: z.boolean(),
  /** Amendment 2: false until the item's description was fetched (providers whose list omits it). */
  detailsFetched: z.boolean(),
  /** The details fetch failed for this item: it imports without a description (UX §18). Implies detailsFetched. */
  detailsFailed: z.boolean(),
  status: z.string().nullable(),
  /** https only, else null. */
  url: z.string().nullable(),
  labels: z.array(z.string()),
  /** Username only; never an email or a source user id (Amendment 2). */
  assignee: z.string().nullable(),
  externalUpdatedAt: isoDateTimeSchema.nullable(),
  removed: z.boolean(),
});
export type ExternalItem = z.infer<typeof externalItemSchema>;

const booleanQueryParam = z.enum(['true', 'false']).transform((value) => value === 'true');

/** `?ids=a,b` or `?ids=a&ids=b`: at most 50 unique uuids. */
const idListQueryParam = z
  .union([z.string().max(50 * 37), z.array(z.string().max(36)).max(INTEGRATION_LIMITS.importMaxItems)])
  .transform((value) => (Array.isArray(value) ? value : value.split(',')).map((part) => part.trim()).filter((part) => part !== ''))
  .pipe(z.array(z.uuid()).max(INTEGRATION_LIMITS.importMaxItems, `At most ${INTEGRATION_LIMITS.importMaxItems} ids`))
  .transform((ids) => [...new Set(ids)]);

/** GET /external-boards/:id/items: 50 per page, keyset on (externalUpdatedAt DESC NULLS LAST, id DESC) (REQ-19). */
export const externalItemsQuerySchema = z.object({
  /** Case-insensitive match on title or key; `%`, `_` and `\` match literally. */
  q: z.string().trim().max(INTEGRATION_LIMITS.itemSearchMax).refine(hasNoNullCharacters, NULL_CHARACTER_MESSAGE).optional(),
  status: z.string().max(INTEGRATION_LIMITS.itemSearchMax).refine(hasNoNullCharacters, NULL_CHARACTER_MESSAGE).optional(),
  includeRemoved: booleanQueryParam.default(false),
  /** Only these items (the Select step re-checks its selection after a board event, UX §10.4). */
  ids: idListQueryParam.optional(),
  /** Opaque, from the previous page's nextCursor. */
  cursor: z.string().max(200).optional(),
});
export type ExternalItemsQuery = z.infer<typeof externalItemsQuerySchema>;

export const externalItemListResponseSchema = z.object({
  items: z.array(externalItemSchema),
  nextCursor: z.string().nullable(),
  /** The board's distinct non-null statuses, ascending (at most 100). */
  statuses: z.array(z.string()),
});
export type ExternalItemListResponse = z.infer<typeof externalItemListResponseSchema>;

const itemIdsSchema = z
  .array(z.uuid())
  .min(1, 'Select at least one task')
  .max(INTEGRATION_LIMITS.importMaxItems, `Select at most ${INTEGRATION_LIMITS.importMaxItems} tasks`)
  .refine((ids) => new Set(ids).size === ids.length, 'Each task can be selected once');

/** POST /external-boards/:id/details (Amendment 2): fetch the descriptions of the selected items. 202 enqueueResponse. */
export const requestItemDetailsBodySchema = z.strictObject({ itemIds: itemIdsSchema });
export type RequestItemDetailsBody = z.infer<typeof requestItemDetailsBodySchema>;

const importNoteSchema = z
  .string()
  .trim()
  .max(INTEGRATION_LIMITS.importNoteMax, `Must be at most ${INTEGRATION_LIMITS.importNoteMax} characters`)
  .refine(hasNoNullCharacters, { message: NULL_CHARACTER_MESSAGE });

/**
 * POST /imports/preview: the brief the import would store; no writes. `projectName` is accepted (and ignored: the brief
 * does not contain it) so the review step can send the same fields it later sends to POST /imports (UX §11.2).
 */
export const previewImportBodySchema = z.strictObject({
  boardId: z.uuid(),
  itemIds: itemIdsSchema,
  note: importNoteSchema.optional(),
  projectName: nameSchema(PROJECT_NAME_MAX_LENGTH).optional(),
});
export type PreviewImportBody = z.infer<typeof previewImportBodySchema>;

export const importPreviewResponseSchema = z.object({
  brief: z.string(),
  length: z.number().int().nonnegative(),
  max: z.number().int().positive(),
  /** Headers, titles and note alone exceed the limit even with every description clipped. */
  tooLarge: z.boolean(),
  /** How many descriptions were clipped to fit the limit. */
  clippedCount: z.number().int().nonnegative(),
});
export type ImportPreviewResponse = z.infer<typeof importPreviewResponseSchema>;

/**
 * POST /imports: one new project from 1–50 tickets (REQ-27). `idempotencyKey` is generated once per review step
 * (C-6): the same key and body return the same project (200), the same key with another body is 409
 * `idempotency_key_reused`. Response: the project detail (201).
 */
export const createImportBodySchema = previewImportBodySchema.extend({
  projectName: nameSchema(PROJECT_NAME_MAX_LENGTH),
  idempotencyKey: z.uuid(),
});
export type CreateImportBody = z.infer<typeof createImportBodySchema>;

/** 404 NOT_FOUND details when selected items are gone or removed (the caller's own ids on that board only). */
export const itemsNotFoundDetailsSchema = z.object({
  reason: z.literal('items_not_found'),
  missingCount: z.number().int().positive(),
  missingItemIds: z.array(z.uuid()),
});
export type ItemsNotFoundDetails = z.infer<typeof itemsNotFoundDetailsSchema>;

/** 400 VALIDATION_FAILED details when headers, titles and note alone exceed the brief limit. */
export const briefTooLargeDetailsSchema = z.object({
  reason: z.literal('brief_too_large'),
  length: z.number().int().positive(),
  max: z.number().int().positive(),
});
