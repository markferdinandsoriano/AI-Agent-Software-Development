import 'server-only';
import { SESSION_ABSOLUTE_LIFETIME_SECONDS } from '@aico/shared';
import { sessionCookieName } from './cookie-name';

export const API_URL = process.env.API_URL ?? 'http://127.0.0.1:4001';
export const SESSION_COOKIE_NAME = sessionCookieName();
export const SESSION_COOKIE_MAX_AGE_SECONDS = SESSION_ABSOLUTE_LIFETIME_SECONDS;
export const IS_PRODUCTION = process.env.NODE_ENV === 'production';
/**
 * Set WEB_TRUST_PROXY=true only when the web server sits behind exactly one reverse proxy that appends the real
 * peer to `x-forwarded-for`. Default false: no client IP is forwarded to the API (see lib/client-ip.ts).
 */
export const WEB_TRUST_PROXY = process.env.WEB_TRUST_PROXY === 'true';
