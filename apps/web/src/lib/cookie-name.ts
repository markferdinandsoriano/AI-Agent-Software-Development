/** Shared by proxy.ts (edge-safe, no server-only) and config.ts. */
export const DEFAULT_SESSION_COOKIE_NAME = 'aico_session';
export const sessionCookieName = (): string => process.env.SESSION_COOKIE_NAME ?? DEFAULT_SESSION_COOKIE_NAME;
