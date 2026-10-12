import {
  BOARD_PROVIDER_META,
  BOARD_PROVIDERS,
  type BoardProvider,
  type BoardSyncStatus,
  type ExternalBoard,
  type McpAuthType,
  type McpConnectionStatus,
  MCP_STATUS_DETAILS,
  type McpStatusDetail,
  type McpToolSummary,
} from '@aico/shared';

/**
 * Words for MCP connections, boards and tools (MCP UX §1). Every status is a word first; the badge variant only
 * reinforces it. External text never passes through here except as data placed into fixed sentences.
 */

export type BadgeVariant = 'neutral' | 'success' | 'warning' | 'destructive' | 'outline';
export interface Word {
  label: string;
  variant: BadgeVariant;
}

/** §1.3: "Jira" even when the server is Atlassian's, because what you import from is Jira. */
const PROVIDER_LABELS: Record<BoardProvider, string> = {
  clickup: 'ClickUp',
  linear: 'Linear',
  jira: 'Jira',
  github_issues: 'GitHub Issues',
  none: 'Tools only',
};

export function isBoardProvider(value: string | null | undefined): value is BoardProvider {
  return value !== null && value !== undefined && (BOARD_PROVIDERS as readonly string[]).includes(value);
}

export function providerLabel(provider: BoardProvider): string {
  return PROVIDER_LABELS[provider];
}

/** A board provider this platform can read boards from (a recorded adapter, REQ-21; §18 (5)). */
export function importSupported(provider: BoardProvider): boolean {
  return provider !== 'none' && BOARD_PROVIDER_META[provider].importSupported;
}

/** §1.6 */
export function authLabel(authType: McpAuthType): string {
  return authType === 'bearer' ? 'API token' : 'OAuth sign-in';
}

const STATUS_WORDS: Record<McpConnectionStatus, Word> = {
  connecting: { label: 'Connecting…', variant: 'outline' },
  connected: { label: 'Connected', variant: 'success' },
  pending_auth: { label: 'Waiting for sign-in', variant: 'warning' },
  error: { label: 'Connection failed', variant: 'destructive' },
  disabled: { label: 'Disabled', variant: 'neutral' },
};

/** §1.1; an unknown value shows as itself. */
export function connectionStatusWord(status: string): Word {
  return Object.hasOwn(STATUS_WORDS, status) ? STATUS_WORDS[status as McpConnectionStatus] : { label: status, variant: 'neutral' };
}

export const DISABLED_SENTENCE =
  'Disabled by an owner or admin. This platform doesn’t contact the server while it’s disabled. Boards and tasks from the last sync stay readable, and imports from them still work.';
export const CONNECTING_SENTENCE = 'Checking the server: connecting and reading its tool list.';

const isStatusDetail = (value: string): value is McpStatusDetail => (MCP_STATUS_DETAILS as readonly string[]).includes(value);

/**
 * The machine code of an `error` connection (§1.2): `statusCode`, else the text before the first space or colon of
 * `statusDetail` (the fallback the spec keeps for defensive rendering).
 */
export function statusCodeOf(connection: { statusCode: string | null; statusDetail: string | null }): string | null {
  if (connection.statusCode) return connection.statusCode;
  const prefix = connection.statusDetail?.trim().split(/[\s:]/, 1)[0] ?? '';
  return prefix && /^[a-z_]+$/.test(prefix) ? prefix : null;
}

/** "Replace the token" (bearer) or "Sign in again" (OAuth). */
export const recoverLabel = (authType: McpAuthType) => (authType === 'bearer' ? 'Replace the token' : 'Sign in again');

/** §1.2: the controlled sentence for a failure code; the web never shows the server's own text. */
export function failureSentence(code: string | null, context: { authType: McpAuthType; host: string }): string {
  const credential = context.authType === 'bearer' ? 'token' : 'sign-in';
  const recover = recoverLabel(context.authType);
  const { host } = context;
  if (code === null) return 'The last check failed.';
  if (!isStatusDetail(code)) return `The last check failed (${code}).`;
  switch (code) {
    case 'auth_rejected':
      return `The server refused the ${credential}. ${recover}, then the connection is checked again.`;
    case 'auth_expired':
      return 'The sign-in expired and couldn’t be renewed. Sign in again.';
    case 'oauth_denied':
      return 'Access was denied on the sign-in page, so nothing was connected. Sign in again to retry.';
    case 'unreachable':
      return `The server at ${host} didn’t answer. Check the address, then test the connection.`;
    case 'timeout':
      return `The server at ${host} took too long to answer. Test the connection to try again.`;
    case 'blocked_address':
      return `${host} points to a private or local network address, and this platform only connects to public https addresses. Use the server’s public address.`;
    case 'protocol_error':
      return `${host} answered, but not as an MCP server. Check that the address is the provider’s MCP server URL.`;
    case 'too_large':
      return 'The server sent a response larger than 2 MB, so it wasn’t read. Test the connection to try again; if it repeats, the server can’t be used here.';
    case 'key_unavailable':
      return `The stored ${credential} can’t be read: this platform’s credential key changed since it was saved. ${recover} to store it again.`;
  }
}

/** The first sentence: up to and including the first period that ends a sentence (not one inside "2.5"). */
export function firstSentence(text: string): string {
  const match = /^.*?[.!?](?=\s|$)/s.exec(text.trim());
  return match ? match[0] : text.trim();
}

/** OAuth error codes whose recovery is signing in again (§5.1). */
export const SIGN_IN_FAILURES: ReadonlySet<string> = new Set(['oauth_denied', 'auth_expired', 'auth_rejected']);

const SYNC_WORDS: Record<BoardSyncStatus, Word> = {
  never: { label: 'Not synced yet', variant: 'outline' },
  syncing: { label: 'Syncing…', variant: 'outline' },
  ok: { label: 'Synced', variant: 'neutral' },
  partial: { label: 'Partly synced', variant: 'warning' },
  error: { label: 'Sync failed', variant: 'destructive' },
};

/** §1.4 */
export function syncWord(status: string): Word {
  return Object.hasOwn(SYNC_WORDS, status) ? SYNC_WORDS[status as BoardSyncStatus] : { label: status, variant: 'neutral' };
}

/**
 * §1.4 partial detail mapping: "{n} entries skipped" and "Showing the 1,000 most recently updated", alone or combined
 * with ";" (the worker's form).
 */
export function partialDetail(detail: string | null): string | null {
  if (!detail) return null;
  const parts = detail
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean)
    .map((part) => {
      const skipped = /(\d[\d,]*)\s+entr(?:y|ies)\s+skipped/i.exec(part);
      if (skipped?.[1]) {
        const n = Number(skipped[1].replaceAll(',', ''));
        return `${n.toLocaleString('en-US')} ${n === 1 ? 'task' : 'tasks'} couldn’t be read and ${n === 1 ? 'is' : 'are'} missing`;
      }
      if (/most recently updated/i.test(part)) return 'only the 1,000 most recently updated tasks were read';
      return part.replace(/\.$/, '');
    });
  return parts.length > 0 ? parts.join(', and ') : null;
}

/**
 * The sync line's text after any relative time (§1.4). `ok` and `partial` start with "Synced {RelativeTime}", which the
 * caller renders; this returns the parts around it.
 */
export function syncLineParts(
  board: Pick<ExternalBoard, 'syncStatus' | 'syncDetail' | 'lastSyncedAt'>,
  context: { provider: string; authType: McpAuthType; host: string },
): { before: string; time: string | null; after: string } {
  switch (board.syncStatus) {
    case 'never':
      return { before: 'Its tasks haven’t been read yet.', time: null, after: '' };
    case 'syncing':
      return { before: `Reading tasks from ${context.provider}…`, time: null, after: '' };
    case 'ok':
      return board.lastSyncedAt ? { before: 'Synced ', time: board.lastSyncedAt, after: '.' } : { before: 'Synced.', time: null, after: '' };
    case 'partial': {
      const gaps = partialDetail(board.syncDetail);
      const tail = gaps ? `, with gaps: ${gaps}.` : ', with gaps.';
      return board.lastSyncedAt ? { before: 'Synced ', time: board.lastSyncedAt, after: tail } : { before: `Synced${tail}`, time: null, after: '' };
    }
    case 'error': {
      const code = board.syncDetail ? statusCodeOf({ statusCode: null, statusDetail: board.syncDetail }) : null;
      const reason = code && isStatusDetail(code) ? ` ${failureSentence(code, context)}` : '';
      const kept = board.lastSyncedAt ? ' Tasks from the sync before it are shown.' : ' No tasks were read.';
      return { before: `The last sync failed.${reason}${kept}`, time: null, after: '' };
    }
  }
}

/** §9.1 short sync words: "Synced 3 min ago" uses the relative time; the rest are words. */
export function syncShort(board: Pick<ExternalBoard, 'syncStatus' | 'lastSyncedAt'>): { label: string; time: string | null } {
  if ((board.syncStatus === 'ok' || board.syncStatus === 'partial') && board.lastSyncedAt) {
    return { label: board.syncStatus === 'ok' ? 'Synced' : 'Partly synced', time: board.lastSyncedAt };
  }
  return { label: syncWord(board.syncStatus).label, time: null };
}

/** §1.5: the server's own declarations. */
export function toolAccess(tool: Pick<McpToolSummary, 'readOnlyHint' | 'destructiveHint'>): Word {
  if (tool.readOnlyHint === true) return { label: 'Read-only', variant: 'outline' };
  if (tool.destructiveHint === true) return { label: 'Can change or delete data', variant: 'warning' };
  if (tool.readOnlyHint === false) return { label: 'Can change data', variant: 'outline' };
  return { label: 'Not declared', variant: 'neutral' };
}

/** §0.2: an external URL is a link only when it parses as https. */
export function httpsUrl(url: string | null | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  return new URL(url).protocol === 'https:' ? url : null;
}

const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

/**
 * The OAuth "Continue to sign in" link (§5.2, M-7, C-23): https, or http on a loopback host (the e2e fake
 * authorization server; the web runs with NODE_ENV=production there). Returns the host to show, or null when the URL
 * must not be offered.
 */
export function authorizeLinkHost(url: string | null | undefined): string | null {
  if (!url || !URL.canParse(url)) return null;
  const parsed = new URL(url);
  if (parsed.protocol === 'https:') return parsed.host;
  if (parsed.protocol === 'http:' && LOOPBACK_HOSTS.has(parsed.hostname)) return parsed.host;
  return null;
}

export const plural = (n: number, one: string, many: string) => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const tasksWord = (n: number) => plural(n, 'task', 'tasks');
