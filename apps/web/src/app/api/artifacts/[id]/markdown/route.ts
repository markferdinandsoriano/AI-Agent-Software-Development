import { proxyArtifactMarkdown } from '@/lib/artifacts/markdown-proxy';
import { API_URL, SESSION_COOKIE_NAME, WEB_TRUST_PROXY } from '@/lib/config';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** "Download Markdown" (ux spec §4.7): same-origin, so the browser never talks to the API directly. */
export async function GET(request: Request, { params }: { params: Promise<{ id: string }> }): Promise<Response> {
  const { id } = await params;
  return proxyArtifactMarkdown({ request, id, apiUrl: API_URL, cookieName: SESSION_COOKIE_NAME, trustProxy: WEB_TRUST_PROXY });
}
