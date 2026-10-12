import type { GitHubConnection, GitHubPermission } from '@aico/shared';
import type { ApiError } from '../api/request';
import type { StatusBadge } from '../projects/format';

/**
 * One vocabulary for the GitHub connection, linked repositories and target branches (GitHub repository connection UX
 * spec §1, §14). Owner logins, repository and branch names are data: callers render them as text nodes only.
 */

const DAY_MS = 24 * 60 * 60 * 1000;
/** "Expires soon" = within 14 days (analysis §3, data analyst). */
export const EXPIRY_WARNING_DAYS = 14;

export const GITHUB_TOKEN_PAGE = 'https://github.com/settings/personal-access-tokens/new';
export const GITHUB_TOKENS_PAGE = 'https://github.com/settings/personal-access-tokens';
export const INTEGRATIONS_PATH = '/settings/integrations';
export const GITHUB_HEADING_ID = 'github-heading';
export const INTEGRATIONS_GITHUB_HREF = `${INTEGRATIONS_PATH}#${GITHUB_HEADING_ID}`;

/** `https://github.com/{login}` built from the API's login only (§0.5). */
export const githubOwnerUrl = (login: string) => `https://github.com/${encodeURIComponent(login)}`;

const PERMISSION_WORDS: Record<GitHubPermission, string> = {
  administration: 'Administration',
  contents: 'Contents',
  pull_requests: 'Pull requests',
  statuses: 'Commit statuses',
};
/** "Administration", "Commit statuses"; the raw value for an unknown permission. */
export function permissionWord(permission: string | null | undefined): string | null {
  if (!permission) return null;
  return Object.hasOwn(PERMISSION_WORDS, permission) ? PERMISSION_WORDS[permission as GitHubPermission] : permission;
}

export const ownerTypeWords = (type: string) => (type === 'Organization' ? 'GitHub organization' : type === 'User' ? 'Personal GitHub account' : type);

export const dayWord = (n: number) => `${n} ${n === 1 ? 'day' : 'days'}`;

/** Whole days left, `floor((expiresAt − now) / 1 day)`; negative once expired. */
export function daysLeft(expiresAt: string, now: Date): number {
  return Math.floor((Date.parse(expiresAt) - now.getTime()) / DAY_MS);
}

type Connected = Extract<GitHubConnection, { connected: true }>;

/**
 * The connection's state at render time (§1.1, first match): none, invalid, expired (Owner/Admin only: they have the
 * date), expiring within 14 days, or active.
 */
export type ConnectionState =
  | { kind: 'none' }
  | { kind: 'invalid'; connection: Connected }
  | { kind: 'expired'; connection: Connected; expiresAt: string }
  | { kind: 'expiring'; connection: Connected; expiresAt: string; days: number }
  | { kind: 'active'; connection: Connected };

export function connectionState(connection: GitHubConnection, now: Date): ConnectionState {
  if (!connection.connected) return { kind: 'none' };
  if (connection.status === 'invalid') return { kind: 'invalid', connection };
  const expiresAt = connection.tokenExpiresAt;
  if (expiresAt) {
    if (Date.parse(expiresAt) <= now.getTime()) return { kind: 'expired', connection, expiresAt };
    const days = daysLeft(expiresAt, now);
    if (days <= EXPIRY_WARNING_DAYS) return { kind: 'expiring', connection, expiresAt, days };
  }
  return { kind: 'active', connection };
}

/** Usable for linking and branch work: connected, working and not expired. */
export const connectionUsable = (state: ConnectionState) => state.kind === 'active' || state.kind === 'expiring';

/** The status badge(s): one word, plus "Expires in {n} days" while expiring (§1.1). */
export function connectionBadges(state: ConnectionState): StatusBadge[] {
  switch (state.kind) {
    case 'none':
      return [{ label: 'Not connected', variant: 'outline' }];
    case 'invalid':
      return [{ label: 'Not working', variant: 'destructive' }];
    case 'expired':
      return [{ label: 'Expired', variant: 'destructive' }];
    case 'expiring':
      return [
        { label: 'Connected', variant: 'success' },
        { label: state.days <= 0 ? 'Expires today' : `Expires in ${dayWord(state.days)}`, variant: 'warning' },
      ];
    case 'active':
      return [{ label: 'Connected', variant: 'success' }];
  }
}

/** The short reason used in banners, announcements and failure text, lower case (§1.1). */
export function statusDetailShort(statusDetail: string | null | undefined, login: string): string {
  if (statusDetail === 'token_rejected') return 'GitHub rejected the token';
  if (statusDetail === 'owner_not_found') return `GitHub no longer finds ${login}`;
  if (statusDetail === 'key_unavailable') return 'the stored token can’t be read';
  if (statusDetail?.startsWith('permission_missing:')) return `the token lacks the ${permissionWord(statusDetail.slice('permission_missing:'.length))} permission`;
  return 'the last check failed';
}

/** The short reason of a connection that isn't usable; null when it is. */
export function connectionShortReason(state: ConnectionState, formatDate: (iso: string) => string): string | null {
  if (state.kind === 'invalid') return statusDetailShort(state.connection.statusDetail, state.connection.ownerLogin);
  if (state.kind === 'expired') return `the token expired on ${formatDate(state.expiresAt)}`;
  return null;
}

/** The body of the connected card's "isn't working" notice (§7.2 item 2). */
export function statusDetailSentence(statusDetail: string | null, login: string): string {
  if (statusDetail === 'token_rejected') return 'GitHub rejected the token. It was revoked, expired or regenerated on GitHub.';
  if (statusDetail === 'owner_not_found') return `GitHub no longer finds ${login}. The account may have been renamed or deleted.`;
  if (statusDetail?.startsWith('permission_missing:')) return `The token lacks the ${permissionWord(statusDetail.slice('permission_missing:'.length))} permission (read and write).`;
  if (statusDetail === 'key_unavailable') {
    return 'The stored token can’t be decrypted with this server’s encryption key; the key or its version changed. Replace the token to store it again.';
  }
  return 'The last check with GitHub failed.';
}

export const sentenceCase = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

/** `retryAfterSeconds` as "{n} seconds" below 90 s, else "{m} minutes" rounded up (§14). */
export function formatRetry(seconds: number): string {
  if (seconds < 90) return `${seconds} ${seconds === 1 ? 'second' : 'seconds'}`;
  const minutes = Math.ceil(seconds / 60);
  return `${minutes} minutes`;
}

// API error details ---------------------------------------------------------------------------------------------

export interface GitHubErrorDetails {
  reason?: string;
  retryAfterSeconds?: number;
  statusDetail?: string;
  permission?: string;
  githubOwner?: string;
  blockedReason?: string;
}

/** The documented `details` fields of a GitHub-route error, read defensively (unknown fields are ignored). */
export function errorDetails(error: ApiError): GitHubErrorDetails {
  const raw = error.details;
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return {};
  const record = raw as Record<string, unknown>;
  const out: GitHubErrorDetails = {};
  for (const key of ['reason', 'statusDetail', 'permission', 'githubOwner', 'blockedReason'] as const) {
    const value = record[key];
    if (typeof value === 'string') out[key] = value;
  }
  if (typeof record.retryAfterSeconds === 'number' && Number.isFinite(record.retryAfterSeconds)) out.retryAfterSeconds = Math.max(1, Math.round(record.retryAfterSeconds));
  return out;
}

export const errorReason = (error: ApiError) => errorDetails(error).reason;

/** The `GITHUB_CONNECTION_INVALID` / `GITHUB_NOT_CONNECTED` sentence used by lists and sections (§14.2). */
export function connectionErrorSentence(error: ApiError, fallbackOwner?: string | null): string | null {
  const details = errorDetails(error);
  if (error.code === 'GITHUB_NOT_CONNECTED') {
    const owner = details.githubOwner ?? fallbackOwner;
    return `GitHub isn’t connected${owner ? ` for ${owner}` : ''}. An owner or admin can connect it in Settings → Integrations.`;
  }
  if (error.code === 'GITHUB_CONNECTION_INVALID') {
    return `The GitHub connection isn’t working: ${statusDetailShort(details.statusDetail, fallbackOwner ?? 'the GitHub owner')}. Fix it in Settings → Integrations.`;
  }
  return null;
}

/** The copy of a GitHub-backed read that failed (§14.2 reads, §0.8 timeout); never the API's raw message for GitHub codes. */
export function githubReadErrorText(error: ApiError, owner?: string | null): string {
  const details = errorDetails(error);
  const connection = connectionErrorSentence(error, owner);
  if (connection) return connection;
  switch (error.code) {
    case 'API_TIMEOUT':
      return 'GitHub didn’t answer in time. Nothing changed.';
    case 'API_UNREACHABLE':
      return 'Can’t reach the API. Nothing changed; try again.';
    case 'GITHUB_PERMISSION_MISSING':
      return `The token lacks the ${permissionWord(details.permission) ?? 'required'} permission for this. Add it on GitHub, then choose Verify again in Settings → Integrations.`;
    case 'RATE_LIMITED':
      if (details.reason === 'github_proxy_limit') return 'GitHub was asked too often in the last minute for this organization. Try again in a minute. Nothing changed.';
      return `GitHub asked to slow down. Try again in ${formatRetry(details.retryAfterSeconds ?? 60)}. Nothing changed.`;
    case 'SERVICE_UNAVAILABLE':
      return details.reason === 'credentials_key_missing'
        ? 'AI Company can’t use GitHub tokens yet: the server has no encryption key. Whoever runs AI Company must set INTEGRATION_CREDENTIALS_KEY on the API and the worker.'
        : 'GitHub didn’t respond. Try again.';
    case 'FORBIDDEN':
      return 'Only owners and admins can do this. Your role may have changed; reload the page.';
    default:
      return error.message;
  }
}

/** True for the two connection codes, which a "Try again" can't fix (§6.5, §4.3). */
export const isConnectionError = (error: ApiError) => error.code === 'GITHUB_NOT_CONNECTED' || error.code === 'GITHUB_CONNECTION_INVALID';
