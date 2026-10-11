import { API_URL, SESSION_COOKIE_NAME, WEB_TRUST_PROXY } from '@/lib/config';
import { proxyDeploymentLog } from '@/lib/releases/download-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** "Download log" of a deployment (Phase 6 ux §5.9, §9.6): same-origin, never rendered. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  return proxyDeploymentLog({
    request,
    id,
    environmentId: query.get('environment'),
    releaseId: query.get('release'),
    apiUrl: API_URL,
    cookieName: SESSION_COOKIE_NAME,
    trustProxy: WEB_TRUST_PROXY,
  });
}
