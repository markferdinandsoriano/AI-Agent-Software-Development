import { type NextRequest, NextResponse } from 'next/server';

const PUBLIC_PREFIXES = ['/login', '/signup', '/invite'];
const SESSION_COOKIE_NAME = process.env.SESSION_COOKIE_NAME ?? 'aico_session';

/** Fast redirect for visitors without a session cookie. The API remains the authority on session validity. */
export function proxy(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  const isPublic = PUBLIC_PREFIXES.some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
  if (isPublic || request.cookies.has(SESSION_COOKIE_NAME)) return NextResponse.next();
  const loginUrl = new URL('/login', request.url);
  if (pathname !== '/') loginUrl.searchParams.set('next', `${pathname}${search}`);
  return NextResponse.redirect(loginUrl);
}

export const config = { matcher: ['/((?!_next/static|_next/image|favicon.ico).*)'] };
