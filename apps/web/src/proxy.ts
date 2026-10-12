import { type NextRequest, NextResponse } from 'next/server';
import { sessionCookieName } from './lib/cookie-name';

const PUBLIC_PREFIXES = ['/login', '/signup', '/invite'];
/** "Download Markdown" is a navigation, not a fetch: without a session it goes to sign in and back to the artifact. */
const MARKDOWN_DOWNLOAD = /^\/api\/artifacts\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/markdown$/i;
/** Release report downloads (Phase 6) are navigations too: back to the release page after signing in. */
const REPORT_DOWNLOAD = /^\/api\/releases\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/report$/i;

/** The MCP OAuth redirect URI (a route handler): without a session it can't finish sign-in. */
const OAUTH_CALLBACK = '/mcp/oauth/callback';

/** Fast redirect for visitors without a session cookie. The API remains the authority on session validity. */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isPublic = PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  if (isPublic || request.cookies.has(sessionCookieName())) return NextResponse.next();
  // The OAuth redirect carries a code and state: never forward them to sign in (MCP UX §5.5, C-5).
  if (pathname === OAUTH_CALLBACK) return NextResponse.redirect(new URL('/mcp?oauth=failed', request.url), 303);
  const download = MARKDOWN_DOWNLOAD.exec(pathname);
  if (download) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', `/artifacts/${download[1]}`);
    return NextResponse.redirect(loginUrl);
  }
  const report = REPORT_DOWNLOAD.exec(pathname);
  if (report) {
    const loginUrl = new URL('/login', request.url);
    loginUrl.searchParams.set('next', `/releases/${report[1]}`);
    return NextResponse.redirect(loginUrl);
  }
  // Route handlers (the live-events stream) answer JSON: an EventSource or fetch can't follow a login redirect.
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } }, { status: 401 });
  }
  const loginUrl = new URL('/login', request.url);
  if (pathname !== '/') loginUrl.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
