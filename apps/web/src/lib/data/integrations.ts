import 'server-only';
import { cache } from 'react';
import { externalBoardListResponseSchema, mcpConnectionDetailSchema, mcpConnectionListResponseSchema } from '@aico/shared';
import { apiGet } from '../api/client';

/** MCP connections and their boards (ADR 0019). Memoized per request so pages and metadata share one call. */
export const getMcpConnections = cache(() => apiGet('/api/v1/mcp-connections', mcpConnectionListResponseSchema));

export const getMcpConnection = cache((id: string) => apiGet(`/api/v1/mcp-connections/${id}`, mcpConnectionDetailSchema));

export const getExternalBoards = cache((connectionId: string) =>
  apiGet(`/api/v1/external-boards?connectionId=${encodeURIComponent(connectionId)}`, externalBoardListResponseSchema),
);
