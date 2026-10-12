import { mcpToolDetailSchema } from '@aico/shared';
import { proxyRead } from '@/lib/live/read-proxy';

export const dynamic = 'force-dynamic';

/** A tool's input schema, loaded when its disclosure first opens (MCP UX §6.6, C-30). */
export async function GET(_request: Request, { params }: { params: Promise<{ id: string; toolId: string }> }) {
  const { id, toolId } = await params;
  return proxyRead([id, toolId], `/api/v1/mcp-connections/${id}/tools/${toolId}`, mcpToolDetailSchema);
}
