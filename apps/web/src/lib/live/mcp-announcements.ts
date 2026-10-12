/**
 * Page announcements for the MCP pages and the import flow (MCP UX §3.5, §5.3, §6.5, §6.9, §9.2, §10.4). Each page
 * region says at most two sentences per refresh and never speaks on first render.
 */

const MAX = 2;
const cap = (sentences: string[]) => sentences.slice(0, MAX).join(' ');

// MCP Servers list (§3.5) -------------------------------------------------------------------------------------

export interface McpListSnapshot {
  items: { id: string; name: string; status: string }[];
}

/** "{Name} is connected." / "{Name}: connection failed." / "{Name} is waiting for sign-in." / "{Name} was removed." */
export function describeMcpListChanges(previous: McpListSnapshot, next: McpListSnapshot): string {
  const before = new Map(previous.items.map((item) => [item.id, item]));
  const present = new Set(next.items.map((item) => item.id));
  const sentences: string[] = [];
  for (const item of next.items) {
    const old = before.get(item.id);
    // A new row follows the person's own add, which already announced.
    if (!old || old.status === item.status) continue;
    if (item.status === 'connected') sentences.push(`${item.name} is connected.`);
    else if (item.status === 'error') sentences.push(`${item.name}: connection failed.`);
    else if (item.status === 'pending_auth') sentences.push(`${item.name} is waiting for sign-in.`);
  }
  for (const item of previous.items) if (!present.has(item.id)) sentences.push(`${item.name} was removed.`);
  return cap(sentences);
}

// Server detail (§5.3, §6.5, §6.9) -------------------------------------------------------------------------------

export interface McpBoardSnapshot {
  id: string;
  name: string;
  syncStatus: string;
  itemCount: number;
}

export interface McpConnectionSnapshot {
  name: string;
  status: string;
  /** The first sentence of the failure copy (§1.2), when `error`. */
  failure: string | null;
  /** The full failure sentence, for the sign-in flips. */
  failureFull: string | null;
  /** The viewer's sign-in row (§5.2): `ready` once a link is offered, `finishing` after the callback returned. */
  signIn: 'preparing' | 'ready' | 'finishing' | 'other' | null;
  authorizeHost: string | null;
  toolCount: number;
  boards: McpBoardSnapshot[];
  /** A live refresh returned 404: the server was deleted while open (§6.9). */
  deleted?: boolean;
}

function boardSentences(previous: McpBoardSnapshot[], next: McpBoardSnapshot[], connectionName: string): string[] {
  if (previous.length === 0 && next.length > 0) return [`${next.length} ${next.length === 1 ? 'board' : 'boards'} found on ${connectionName}.`];
  const before = new Map(previous.map((board) => [board.id, board.syncStatus]));
  const sentences: string[] = [];
  for (const board of next) {
    const old = before.get(board.id);
    if (old === undefined || old === board.syncStatus) continue;
    if (board.syncStatus === 'ok') sentences.push(`${board.name} synced: ${board.itemCount} ${board.itemCount === 1 ? 'task' : 'tasks'}.`);
    else if (board.syncStatus === 'error') sentences.push(`${board.name}: sync failed.`);
    else if (board.syncStatus === 'partial') sentences.push(`${board.name} partly synced.`);
  }
  return sentences;
}

function statusSentence(previous: McpConnectionSnapshot, next: McpConnectionSnapshot): string | null {
  if (previous.status === next.status) {
    if (next.status === 'pending_auth' && previous.signIn === 'preparing' && next.signIn === 'ready' && next.authorizeHost) {
      return `Sign-in is ready. Continue to sign in at ${next.authorizeHost}.`;
    }
    return null;
  }
  const fromSignIn = previous.signIn === 'finishing' || (previous.status === 'connecting' && next.signIn === 'finishing');
  switch (next.status) {
    case 'connected':
      return fromSignIn ? `Signed in. ${next.name} is connected.` : `${next.name} is connected.`;
    case 'error':
      if (previous.signIn === 'finishing' || fromSignIn) return `Sign-in didn’t finish: ${next.failureFull ?? next.failure ?? 'the last check failed.'}`;
      if (previous.status === 'pending_auth' && previous.signIn === 'preparing') return `Sign-in couldn’t start: ${next.failure ?? 'the last check failed.'}`;
      return `Connection failed: ${next.failure ?? 'the last check failed.'}`;
    case 'disabled':
      return `${next.name} disabled.`;
    case 'pending_auth':
      return previous.status === 'connecting' ? null : `${next.name} is waiting for sign-in.`;
    default:
      // `connecting` always follows a person's own action, which already announced.
      return null;
  }
}

export function describeMcpConnectionChanges(previous: McpConnectionSnapshot, next: McpConnectionSnapshot): string {
  if (next.deleted) return previous.deleted ? '' : 'This server was deleted.';
  const sentences: string[] = [];
  const status = statusSentence(previous, next);
  if (status) sentences.push(status);
  sentences.push(...boardSentences(previous.boards, next.boards, next.name));
  if (previous.toolCount !== next.toolCount && previous.status === next.status) sentences.push(`Tools updated: ${next.toolCount} tools.`);
  return cap(sentences);
}

// Import flow, steps 1–2 (§9.2, §10.4) ------------------------------------------------------------------------

export interface ImportSnapshot {
  step: 1 | 2;
  connections: { id: string; name: string; status: string; boardCount: number }[];
  board: { id: string; syncStatus: string; itemCount: number; failure: string | null } | null;
}

export function describeImportChanges(previous: ImportSnapshot, next: ImportSnapshot): string {
  if (previous.step !== next.step) return '';
  const sentences: string[] = [];
  if (next.step === 1) {
    const before = new Map(previous.connections.map((c) => [c.id, c]));
    for (const connection of next.connections) {
      const old = before.get(connection.id);
      if (!old) continue;
      if (old.status !== 'connected' && connection.status === 'connected') sentences.push(`${connection.name} is connected.`);
      if (old.boardCount === 0 && connection.boardCount > 0) {
        sentences.push(`${connection.boardCount} ${connection.boardCount === 1 ? 'board' : 'boards'} found on ${connection.name}.`);
      }
    }
    return cap(sentences);
  }
  const before = previous.board;
  const after = next.board;
  if (!before || !after || before.id !== after.id || before.syncStatus === after.syncStatus) return '';
  if (after.syncStatus === 'ok') return `Board refreshed: ${after.itemCount} ${after.itemCount === 1 ? 'task' : 'tasks'}.`;
  if (after.syncStatus === 'error') return `Refresh failed: ${after.failure ?? 'the sync didn’t finish.'}`;
  if (after.syncStatus === 'partial') return 'Board partly refreshed.';
  return '';
}
