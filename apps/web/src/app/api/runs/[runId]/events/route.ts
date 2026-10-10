import { runEventListResponseSchema } from '@aico/shared';
import { proxyRead } from '@/lib/live/read-proxy';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ runId: string }> }) {
  const { runId } = await params;
  return proxyRead([runId], `/api/v1/runs/${runId}/events`, runEventListResponseSchema);
}
