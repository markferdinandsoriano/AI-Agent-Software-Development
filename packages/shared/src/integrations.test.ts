import { describe, expect, it } from 'vitest';
import {
  AUDIT_ACTIONS,
  AUDIT_TARGET_TYPES,
  BOARD_PROVIDER_META,
  BOARD_PROVIDER_REQUIRED_TOOLS,
  BOARD_PROVIDERS,
  BOARD_SYNC_STATUSES,
  createImportBodySchema,
  createMcpConnectionBodySchema,
  enqueueResponseSchema,
  externalItemSchema,
  externalItemsQuerySchema,
  importPreviewResponseSchema,
  itemsNotFoundDetailsSchema,
  mcpConnectionListResponseSchema,
  INTEGRATION_ERROR_REASONS,
  INTEGRATION_LIMITS,
  INTEGRATIONS_QUEUE,
  LIVE_EVENT_TYPES,
  liveEventSchema,
  MCP_STATUS_DETAIL_TEXT,
  MCP_STATUS_DETAILS,
  mcpConnectionDetailSchema,
  mcpConnectionSchema,
  mcpOauthCallbackBodySchema,
  mcpToolDetailSchema,
  mcpToolSummarySchema,
  previewImportBodySchema,
  PROJECT_BRIEF_MAX_LENGTH,
  PROJECT_NAME_MAX_LENGTH,
  projectSourceSchema,
  requestItemDetailsBodySchema,
  updateMcpConnectionBodySchema,
} from './index.ts';

const id = () => crypto.randomUUID();
const bearer = (overrides: Record<string, unknown> = {}) => ({ name: 'ClickUp', url: 'https://mcp.clickup.com/mcp', authType: 'bearer', token: 'pk_123456789', ...overrides });
const oauth = (overrides: Record<string, unknown> = {}) => ({ name: 'Linear', url: 'https://mcp.linear.app/mcp', authType: 'oauth', ...overrides });
const SECRET_KEY = /token|secret|code|state|verifier|cipher|password|iv$|tag$/i;

/** Every key of an object schema, recursively (nested objects and arrays of objects). */
function schemaKeys(schema: unknown, prefix = ''): string[] {
  const def = (schema as { def?: { type?: string; shape?: Record<string, unknown>; innerType?: unknown; element?: unknown } }).def;
  if (!def) return [];
  if (def.type === 'object' && def.shape)
    return Object.entries(def.shape).flatMap(([key, value]) => [`${prefix}${key}`, ...schemaKeys(value, `${prefix}${key}.`)]);
  if ((def.type === 'nullable' || def.type === 'optional') && def.innerType) return schemaKeys(def.innerType, prefix);
  if (def.type === 'array' && def.element) return schemaKeys(def.element, prefix);
  return [];
}

describe('createMcpConnectionBodySchema', () => {
  it('accepts a bearer and an oauth connection, trimming the name and normalizing the URL', () => {
    const parsed = createMcpConnectionBodySchema.parse(bearer({ name: '  ClickUp  ', url: 'HTTPS://MCP.ClickUp.com:443/mcp' }));
    expect(parsed).toMatchObject({ name: 'ClickUp', url: 'https://mcp.clickup.com/mcp', authType: 'bearer', token: 'pk_123456789' });
    expect(createMcpConnectionBodySchema.parse(oauth({ clientId: 'abc', clientSecret: 's3cr3t-value' }))).toMatchObject({ authType: 'oauth', clientId: 'abc' });
  });

  it('refuses non-https schemes, credentials in the URL, fragments and overlong URLs (AC-4)', () => {
    for (const url of [
      'http://x.example/mcp',
      'ftp://x.example',
      'https://user:pw@x.example/mcp',
      'https://user@x.example/mcp',
      'https://x.example/mcp#a',
      'https://x.example/mcp#',
      'javascript:alert(1)',
      'not a url',
      `https://x.example/${'a'.repeat(INTEGRATION_LIMITS.urlMax)}`,
    ])
      expect(createMcpConnectionBodySchema.safeParse(oauth({ url })).success, url).toBe(false);
  });

  it('requires a token for bearer and refuses one for oauth (AC-4)', () => {
    expect(createMcpConnectionBodySchema.safeParse(bearer({ token: undefined })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(oauth({ token: 'pk_123456789' })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(bearer({ clientSecret: 'x' })).success).toBe(false);
  });

  it('CR-1: an OAuth client secret requires its client id (a secret alone would be discarded)', () => {
    const alone = createMcpConnectionBodySchema.safeParse(oauth({ clientSecret: 's3cr3t-value' }));
    expect(alone.success).toBe(false);
    expect(alone.error?.issues).toEqual([expect.objectContaining({ path: ['clientId'], message: 'Enter the client id that goes with this client secret' })]);
    expect(createMcpConnectionBodySchema.safeParse(oauth({ clientId: 'abc' })).success).toBe(true);
    expect(createMcpConnectionBodySchema.safeParse(oauth({})).success).toBe(true);
  });

  it('bounds the token to 8–4,000 visible characters (it becomes an HTTP header)', () => {
    expect(createMcpConnectionBodySchema.safeParse(bearer({ token: 'short' })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(bearer({ token: 'x'.repeat(INTEGRATION_LIMITS.tokenMax + 1) })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(bearer({ token: 'pk_1234\r\nX-Evil: 1' })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(bearer({ token: 'pk_1234 5678' })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(bearer({ token: 'x'.repeat(INTEGRATION_LIMITS.tokenMax) })).success).toBe(true);
  });

  it('limits names to 1–60 characters and refuses NUL', () => {
    expect(createMcpConnectionBodySchema.safeParse(oauth({ name: 'n'.repeat(61) })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(oauth({ name: '   ' })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(oauth({ name: 'a\u0000b' })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(oauth({ name: 'n'.repeat(60) })).success).toBe(true);
  });

  it('bounds the OAuth client id and secret', () => {
    expect(createMcpConnectionBodySchema.safeParse(oauth({ clientId: 'x'.repeat(501) })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(oauth({ clientSecret: 'x'.repeat(4001) })).success).toBe(false);
    expect(createMcpConnectionBodySchema.safeParse(oauth({ clientSecret: 's' })).success).toBe(false);
  });
});

describe('updateMcpConnectionBodySchema', () => {
  it('needs at least one field and accepts each alone', () => {
    expect(updateMcpConnectionBodySchema.safeParse({}).success).toBe(false);
    for (const body of [{ name: 'New' }, { token: 'pk_987654321' }, { boardProvider: 'clickup' }, { enabled: false }])
      expect(updateMcpConnectionBodySchema.safeParse(body).success, JSON.stringify(body)).toBe(true);
  });

  it('refuses unknown fields and bad values', () => {
    expect(updateMcpConnectionBodySchema.safeParse({ url: 'https://x.example' }).success).toBe(false);
    expect(updateMcpConnectionBodySchema.safeParse({ boardProvider: 'trello' }).success).toBe(false);
    expect(updateMcpConnectionBodySchema.safeParse({ token: 'short' }).success).toBe(false);
  });
});

describe('mcpOauthCallbackBodySchema', () => {
  it('takes a state with exactly one of code or error (C-4)', () => {
    expect(mcpOauthCallbackBodySchema.safeParse({ state: 's'.repeat(43), code: 'c' }).success).toBe(true);
    expect(mcpOauthCallbackBodySchema.safeParse({ state: 's'.repeat(43), error: 'access_denied' }).success).toBe(true);
    expect(mcpOauthCallbackBodySchema.safeParse({ state: 's'.repeat(43) }).success).toBe(false);
    expect(mcpOauthCallbackBodySchema.safeParse({ state: 's'.repeat(43), code: 'c', error: 'access_denied' }).success).toBe(false);
    expect(mcpOauthCallbackBodySchema.safeParse({ code: 'c' }).success).toBe(false);
    expect(mcpOauthCallbackBodySchema.safeParse({ state: 's'.repeat(1025), code: 'c' }).success).toBe(false);
  });
});

describe('connection DTOs', () => {
  it('have no field that could carry a secret (REQ-36); hasSecret and secretLast4 are the only hints', () => {
    for (const schema of [mcpConnectionSchema, mcpConnectionDetailSchema, mcpToolSummarySchema, mcpToolDetailSchema]) {
      const keys = schemaKeys(schema).filter((key) => SECRET_KEY.test(key));
      // Named non-secrets: presence/last-4 hints, the status machine code and the sign-in link's expiry time.
      expect(keys.filter((key) => !['hasSecret', 'secretLast4', 'statusCode', 'oauthStateExpiresAt'].includes(key))).toEqual([]);
    }
  });

  it('the detail lists tools without input schemas (C-30); the tool detail carries it', () => {
    expect(schemaKeys(mcpConnectionDetailSchema)).not.toContain('tools.inputSchema');
    expect(schemaKeys(mcpToolDetailSchema)).toContain('inputSchema');
  });

  it('url is nullable (ADMIN+ only, C-24) and host is always present', () => {
    const base = {
      id: id(), name: 'n', url: null, host: 'mcp.clickup.com', authType: 'bearer', status: 'connected', statusCode: null, statusDetail: null,
      boardProvider: 'clickup', boardProviderSetByAdmin: false, toolCount: 3, toolsTruncated: false, boardCount: 1,
      hasSecret: true, secretLast4: '6789', serverName: null, serverVersion: null,
      lastCheckedAt: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
    };
    expect(mcpConnectionSchema.parse(base).url).toBeNull();
    expect(mcpConnectionSchema.safeParse({ ...base, host: undefined }).success).toBe(false);
  });

  it('every status detail code has human text', () => {
    for (const code of MCP_STATUS_DETAILS) expect(MCP_STATUS_DETAIL_TEXT[code]).toMatch(/\S/);
    expect(MCP_STATUS_DETAILS).toEqual(
      expect.arrayContaining(['auth_rejected', 'auth_expired', 'oauth_denied', 'unreachable', 'timeout', 'blocked_address', 'protocol_error', 'too_large', 'key_unavailable']),
    );
  });
});

describe('boards and items', () => {
  it('parses includeRemoved strictly ("false" is false)', () => {
    expect(externalItemsQuerySchema.parse({ includeRemoved: 'false' }).includeRemoved).toBe(false);
    expect(externalItemsQuerySchema.parse({ includeRemoved: 'true' }).includeRemoved).toBe(true);
    expect(externalItemsQuerySchema.parse({}).includeRemoved).toBe(false);
    expect(externalItemsQuerySchema.safeParse({ includeRemoved: 'yes' }).success).toBe(false);
    expect(externalItemsQuerySchema.safeParse({ q: 'x'.repeat(201) }).success).toBe(false);
  });

  it('items carry detailsFetched and detailsFailed (Amendment 2, UX §18)', () => {
    expect(schemaKeys(externalItemSchema)).toEqual(expect.arrayContaining(['detailsFetched', 'detailsFailed']));
  });

  it('accepts ids as a comma list or repeated, at most 50 unique uuids (UX §10.4)', () => {
    const [a, b] = [id(), id()];
    expect(externalItemsQuerySchema.parse({ ids: `${a},${b}` }).ids).toEqual([a, b]);
    expect(externalItemsQuerySchema.parse({ ids: [a, b, a] }).ids).toEqual([a, b]);
    expect(externalItemsQuerySchema.parse({}).ids).toBeUndefined();
    expect(externalItemsQuerySchema.safeParse({ ids: 'nope' }).success).toBe(false);
    expect(externalItemsQuerySchema.safeParse({ ids: Array.from({ length: 51 }, id).join(',') }).success).toBe(false);
  });

  it('board sync statuses are the five of REQ-18', () => {
    expect(BOARD_SYNC_STATUSES).toEqual(['never', 'syncing', 'ok', 'partial', 'error']);
  });

  it('a details request is 1–50 unique item ids (Amendment 2)', () => {
    expect(requestItemDetailsBodySchema.safeParse({ itemIds: [id()] }).success).toBe(true);
    expect(requestItemDetailsBodySchema.safeParse({ itemIds: [] }).success).toBe(false);
    expect(requestItemDetailsBodySchema.safeParse({ itemIds: Array.from({ length: 51 }, id) }).success).toBe(false);
    const dup = id();
    expect(requestItemDetailsBodySchema.safeParse({ itemIds: [dup, dup] }).success).toBe(false);
  });
});

describe('createImportBodySchema', () => {
  const body = (overrides: Record<string, unknown> = {}) => ({ boardId: id(), itemIds: [id()], projectName: 'P', idempotencyKey: id(), ...overrides });

  it('bounds an import to 1–50 unique items', () => {
    expect(createImportBodySchema.safeParse(body()).success).toBe(true);
    expect(createImportBodySchema.safeParse(body({ itemIds: [] })).success).toBe(false);
    expect(createImportBodySchema.safeParse(body({ itemIds: Array.from({ length: 51 }, id) })).success).toBe(false);
    const dup = id();
    expect(createImportBodySchema.safeParse(body({ itemIds: [dup, dup] })).success).toBe(false);
  });

  it('requires a uuid idempotency key in the body (C-6)', () => {
    expect(createImportBodySchema.safeParse(body({ idempotencyKey: undefined })).success).toBe(false);
    expect(createImportBodySchema.safeParse(body({ idempotencyKey: 'abc' })).success).toBe(false);
  });

  it('validates the project name like a hand-written project (C-8) and the note to 4,000 characters', () => {
    expect(createImportBodySchema.safeParse(body({ projectName: 'n'.repeat(PROJECT_NAME_MAX_LENGTH + 1) })).success).toBe(false);
    expect(createImportBodySchema.safeParse(body({ projectName: 'a\u0000' })).success).toBe(false);
    expect(createImportBodySchema.safeParse(body({ projectName: '  ' })).success).toBe(false);
    expect(createImportBodySchema.safeParse(body({ note: 'n'.repeat(4001) })).success).toBe(false);
    expect(createImportBodySchema.safeParse(body({ note: 'a\u0000' })).success).toBe(false);
    expect(createImportBodySchema.parse(body({ note: '  hi  ' })).note).toBe('hi');
  });

  it('the preview takes the same selection without a key or name', () => {
    expect(previewImportBodySchema.safeParse({ boardId: id(), itemIds: [id()] }).success).toBe(true);
    expect(previewImportBodySchema.safeParse({ boardId: id(), itemIds: [] }).success).toBe(false);
    // UX §11.2: the review step may send its project name too (ignored by the brief); never a key.
    expect(previewImportBodySchema.safeParse({ boardId: id(), itemIds: [id()], projectName: 'P' }).success).toBe(true);
    expect(previewImportBodySchema.safeParse({ boardId: id(), itemIds: [id()], projectName: ' ' }).success).toBe(false);
    expect(previewImportBodySchema.safeParse({ boardId: id(), itemIds: [id()], idempotencyKey: id() }).success).toBe(false);
  });
});

describe('constants', () => {
  it('caps the brief at the hand-written brief limit (C-2)', () => {
    expect(INTEGRATION_LIMITS.briefMaxChars).toBe(20_000);
    expect(INTEGRATION_LIMITS.briefMaxChars).toBe(PROJECT_BRIEF_MAX_LENGTH);
    expect(INTEGRATION_LIMITS).toMatchObject({ connectionsPerOrg: 20, boardsPerConnection: 50, itemsPerBoardSync: 1000, importMaxItems: 50, importNoteMax: 4000 });
  });

  it('has a label and a preset for every provider; "none" is Tools only', () => {
    for (const provider of BOARD_PROVIDERS) expect(BOARD_PROVIDER_META[provider].label).toMatch(/\S/);
    expect(BOARD_PROVIDER_META.none).toMatchObject({ label: 'Tools only', presetUrl: null, importSupported: false });
    for (const provider of BOARD_PROVIDERS.filter((p) => p !== 'none')) expect(BOARD_PROVIDER_META[provider].presetUrl).toMatch(/^https:\/\//);
  });

  it('uses its own queue', () => {
    expect(INTEGRATIONS_QUEUE).toBe('integrations');
  });

  it('lists the error reasons of C-3 and Amendment 2', () => {
    expect(INTEGRATION_ERROR_REASONS).toEqual(
      expect.arrayContaining(['connection_limit', 'name_taken', 'connection_disabled', 'provider_tools_missing', 'idempotency_key_reused', 'items_not_found', 'brief_too_large', 'no_board_provider', 'details_pending', 'credential_key_missing']),
    );
  });

  it('enqueue responses say whether a job was queued (REQ-43)', () => {
    expect(enqueueResponseSchema.parse({ enqueued: false })).toEqual({ enqueued: false });
  });
});

describe('UX §18 contract additions', () => {
  it('the list says whether credentials are configured; the detail carries the sign-in and owner fields', () => {
    expect(schemaKeys(mcpConnectionListResponseSchema)).toContain('credentialsConfigured');
    expect(schemaKeys(mcpConnectionDetailSchema)).toEqual(
      expect.arrayContaining(['statusCode', 'statusDetail', 'oauthStartedBy', 'oauthStateExpiresAt', 'oauthClientId', 'boardProviderSetByAdmin', 'createdBy']),
    );
  });

  it('only ClickUp imports in this release (recorded fixtures)', () => {
    expect(BOARD_PROVIDERS.filter((p) => BOARD_PROVIDER_META[p].importSupported)).toEqual(['clickup']);
    // The recorded ClickUp tools (apps/worker/src/boards/__fixtures__/clickup); every adapter needs at least one tool.
    expect(BOARD_PROVIDER_REQUIRED_TOOLS.clickup).toEqual(['clickup_get_workspace_hierarchy', 'clickup_filter_tasks', 'clickup_get_task']);
    for (const provider of BOARD_PROVIDERS.filter((p) => p !== 'none')) expect(BOARD_PROVIDER_REQUIRED_TOOLS[provider].length).toBeGreaterThan(0);
  });

  it('the preview reports clipped descriptions; items_not_found lists the missing ids', () => {
    expect(importPreviewResponseSchema.parse({ brief: 'b', length: 1, max: 20_000, tooLarge: false, clippedCount: 2 }).clippedCount).toBe(2);
    const missing = id();
    expect(itemsNotFoundDetailsSchema.parse({ reason: 'items_not_found', missingCount: 1, missingItemIds: [missing] }).missingItemIds).toEqual([missing]);
  });
});

describe('audit and live events', () => {
  it('registers the integration audit actions and target types (C-18)', () => {
    expect(Object.values(AUDIT_ACTIONS)).toEqual(
      expect.arrayContaining([
        'mcp_connection.created', 'mcp_connection.updated', 'mcp_connection.deleted', 'mcp_connection.test_requested',
        'mcp_connection.reauthorize_requested', 'mcp_connection.authorized', 'external_board.sync_requested',
        'external_board.details_requested', 'project.imported',
      ]),
    );
    expect(AUDIT_TARGET_TYPES).toEqual(expect.arrayContaining(['mcp_connection', 'external_board']));
  });

  it('registers the two live event types with connectionId and boardId (C-19)', () => {
    expect(LIVE_EVENT_TYPES).toEqual(expect.arrayContaining(['mcp_connection.status', 'external_board.status']));
    const event = liveEventSchema.parse({
      v: 1, organizationId: id(), type: 'external_board.status', connectionId: id(), boardId: id(), status: 'ok', at: new Date().toISOString(),
    });
    expect(Object.keys(event).sort()).toEqual(['at', 'boardId', 'connectionId', 'organizationId', 'status', 'type', 'v']);
  });
});

describe('projectSourceSchema', () => {
  it('describes an import without secrets or descriptions', () => {
    const source = {
      provider: 'clickup', connectionName: 'ClickUp', boardName: 'Sprint', importedAt: new Date().toISOString(),
      importedBy: { id: id(), name: 'Ada' }, connectionRemoved: false, items: [{ key: 'CU-1', title: 'T', url: null }],
    };
    expect(projectSourceSchema.parse(source)).toEqual(source);
    expect(schemaKeys(projectSourceSchema).filter((key) => SECRET_KEY.test(key) || /description/.test(key))).toEqual([]);
  });
});
