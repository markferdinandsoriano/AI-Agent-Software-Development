import type { NextRequest } from 'next/server';
import { externalItemListResponseSchema, externalItemsQuerySchema } from '@aico/shared';
import { proxyRead } from '@/lib/live/read-proxy';
import { jsonError } from '@/lib/live/proxy-stream';

export const dynamic = 'force-dynamic';

/**
 * One page of a board's tasks for the import Select step (MCP UX §10): search, status filter, cursor, and an `ids`
 * re-check of the selection after a sync. The query is validated with the shared schema and rebuilt, never passed on raw.
 */
export async function GET(request: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const search = request.nextUrl.searchParams;
  const ids = search.getAll('ids');
  const parsed = externalItemsQuerySchema.safeParse({
    q: search.get('q') ?? undefined,
    status: search.get('status') ?? undefined,
    includeRemoved: search.get('includeRemoved') ?? undefined,
    ids: ids.length === 0 ? undefined : ids.length === 1 ? ids[0] : ids,
    cursor: search.get('cursor') ?? undefined,
  });
  if (!parsed.success) return jsonError(400, 'VALIDATION_FAILED', 'Invalid query.');
  const query = new URLSearchParams();
  if (parsed.data.q) query.set('q', parsed.data.q);
  if (parsed.data.status) query.set('status', parsed.data.status);
  if (parsed.data.includeRemoved) query.set('includeRemoved', 'true');
  if (parsed.data.ids) query.set('ids', parsed.data.ids.join(','));
  if (parsed.data.cursor) query.set('cursor', parsed.data.cursor);
  const suffix = query.size > 0 ? `?${query.toString()}` : '';
  return proxyRead([id], `/api/v1/external-boards/${id}/items${suffix}`, externalItemListResponseSchema);
}
