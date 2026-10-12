import type { ExternalBoard, ExternalItem, McpConnection, McpConnectionDetail, McpToolSummary } from '@aico/shared';

let counter = 0;
/** A fresh v4-shaped uuid per call. */
export function mcpId(): string {
  counter += 1;
  return `0190a000-0000-4000-8000-${counter.toString(16).padStart(12, '0')}`;
}

const at = '2026-10-11T10:00:00.000Z';

export function mcpConnection(overrides: Partial<McpConnection> = {}): McpConnection {
  return {
    id: mcpId(),
    name: 'ClickUp',
    url: 'https://mcp.clickup.com/mcp',
    host: 'mcp.clickup.com',
    authType: 'bearer',
    status: 'connected',
    statusCode: null,
    statusDetail: null,
    boardProvider: 'clickup',
    boardProviderSetByAdmin: false,
    toolCount: 3,
    toolsTruncated: false,
    boardCount: 1,
    hasSecret: true,
    secretLast4: '6789',
    serverName: 'clickup-mcp',
    serverVersion: '1.4.0',
    lastCheckedAt: at,
    createdAt: at,
    updatedAt: at,
    ...overrides,
  };
}

export function mcpTool(overrides: Partial<McpToolSummary> = {}): McpToolSummary {
  return { id: mcpId(), name: 'clickup_filter_tasks', title: null, description: 'Find tasks.', readOnlyHint: true, destructiveHint: null, ...overrides };
}

export function externalBoard(overrides: Partial<ExternalBoard> = {}): ExternalBoard {
  return {
    id: mcpId(),
    connectionId: mcpId(),
    name: 'Sprint 12',
    path: 'Engineering / Q4',
    url: 'https://app.clickup.com/l/123',
    itemCount: 12,
    syncStatus: 'ok',
    syncDetail: null,
    lastSyncedAt: at,
    ...overrides,
  };
}

export function mcpDetail(overrides: Partial<McpConnectionDetail> = {}): McpConnectionDetail {
  return {
    ...mcpConnection(),
    tools: [],
    boards: [],
    authorizeUrl: null,
    oauthStartedBy: null,
    oauthStateExpiresAt: null,
    oauthClientId: null,
    createdBy: { id: mcpId(), name: 'Olive Owner' },
    ...overrides,
  };
}

export function externalItem(overrides: Partial<ExternalItem> = {}): ExternalItem {
  const id = mcpId();
  return {
    id,
    key: `ENG-${counter}`,
    title: `Task ${counter}`,
    description: '',
    descriptionTruncated: false,
    detailsFetched: true,
    detailsFailed: false,
    status: 'to do',
    url: `https://app.clickup.com/t/${counter}`,
    labels: [],
    assignee: null,
    externalUpdatedAt: at,
    removed: false,
    ...overrides,
  };
}
