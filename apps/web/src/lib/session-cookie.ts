import 'server-only';
import { cookies } from 'next/headers';
import { IS_PRODUCTION, SESSION_COOKIE_MAX_AGE_SECONDS, SESSION_COOKIE_NAME } from './config';

export async function setSessionCookie(token: string): Promise<void> {
  (await cookies()).set(SESSION_COOKIE_NAME, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: IS_PRODUCTION,
    path: '/',
    maxAge: SESSION_COOKIE_MAX_AGE_SECONDS,
  });
}

export async function clearSessionCookie(): Promise<void> {
  (await cookies()).delete(SESSION_COOKIE_NAME);
}
