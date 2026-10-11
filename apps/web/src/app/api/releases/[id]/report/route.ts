import { API_URL, SESSION_COOKIE_NAME, WEB_TRUST_PROXY } from '@/lib/config';
import { proxyReleaseReport } from '@/lib/releases/download-proxy';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** "Download JSON" / "Download Markdown" of a release report version (Phase 6 ux §5.7): same-origin. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  const query = new URL(request.url).searchParams;
  return proxyReleaseReport({ request, id, format: query.get('format'), version: query.get('version'), apiUrl: API_URL, cookieName: SESSION_COOKIE_NAME, trustProxy: WEB_TRUST_PROXY });
}
