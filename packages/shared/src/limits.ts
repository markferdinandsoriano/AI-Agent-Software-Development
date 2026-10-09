/** Absolute session lifetime; also the session cookie Max-Age. No session outlives this. */
export const SESSION_ABSOLUTE_LIFETIME_SECONDS = 30 * 24 * 60 * 60;
export const SESSION_ABSOLUTE_LIFETIME_MS = SESSION_ABSOLUTE_LIFETIME_SECONDS * 1000;

/** The invitation list returns at most this many invitations (newest first) with no cursor. */
export const INVITATION_LIST_CAP = 200;
