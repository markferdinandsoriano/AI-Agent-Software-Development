import { API_URL, SESSION_COOKIE_NAME, WEB_TRUST_PROXY } from '@/lib/config';
import { proxyCheckLog } from '@/lib/repositories/log-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** "Download log" on the pull request page (Phase 4 ux §5.4.1) and the release page (Phase 6 ux §5.4): same-origin, so the browser never talks to the API. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  return proxyCheckLog({ request, id, pullRequestId: query.get('pr'), releaseId: query.get('release'), apiUrl: API_URL, cookieName: SESSION_COOKIE_NAME, trustProxy: WEB_TRUST_PROXY });
}
