import { taskOutputResponseSchema } from '@aico/shared';
import { proxyRead } from '@/lib/live/read-proxy';

export const dynamic = 'force-dynamic';

export async function GET(_request: Request, { params }: { params: Promise<{ projectId: string; taskId: string }> }) {
  const { projectId, taskId } = await params;
  return proxyRead([projectId, taskId], `/api/v1/projects/${projectId}/tasks/${taskId}/output`, taskOutputResponseSchema);
}
