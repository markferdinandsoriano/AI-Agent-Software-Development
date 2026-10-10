import { type NextRequest, NextResponse } from 'next/server';
import { sessionCookieName } from './lib/cookie-name';

const PUBLIC_PREFIXES = ['/login', '/signup', '/invite'];

/** Fast redirect for visitors without a session cookie. The API remains the authority on session validity. */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isPublic = PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  if (isPublic || request.cookies.has(sessionCookieName())) return NextResponse.next();
  // Route handlers (the live-events stream) answer JSON: an EventSource or fetch can't follow a login redirect.
  if (pathname === '/api' || pathname.startsWith('/api/')) {
    return NextResponse.json({ error: { code: 'UNAUTHENTICATED', message: 'Sign in to continue.' } }, { status: 401 });
  }
  const loginUrl = new URL('/login', request.url);
  if (pathname !== '/') loginUrl.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
