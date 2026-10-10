import { API_URL, SESSION_COOKIE_NAME, WEB_TRUST_PROXY } from '@/lib/config';
import { proxyEventStream } from '@/lib/live/proxy-stream';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

/** Same-origin SSE endpoint for the browser's EventSource; the browser never talks to the API directly. */
export function GET(request: Request): Promise<Response> {
  return proxyEventStream({ request, apiUrl: API_URL, cookieName: SESSION_COOKIE_NAME, trustProxy: WEB_TRUST_PROXY });
}
