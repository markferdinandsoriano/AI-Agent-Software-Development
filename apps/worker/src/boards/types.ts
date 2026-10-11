import type { McpSession } from '@aico/mcp-client';
import type { BoardProvider } from '@aico/shared';

/**
 * Board adapters (ADR 0019): each maps one provider's read-only MCP tools to a normalized snapshot of boards and items.
 * They call only their own tools, validate every result, skip and count malformed entries, and return text as found
 * (the board sync clips it, strips NUL characters and keeps only https URLs).
 */

export type AdapterProvider = Exclude<BoardProvider, 'none'>;

/** The session surface an adapter uses (tests pass a stub returning recorded fixtures). */
export type BoardSession = Pick<McpSession, 'callTool'>;

export interface ExternalBoardInput {
  externalId: string;
  name: string;
  /** Breadcrumb, e.g. "Space / Folder". */
  path: string | null;
  url: string | null;
}

export interface ExternalItemInput {
  externalId: string;
  key: string | null;
  title: string;
  /** Null when the list call carries no description (the item_details job fetches it, Amendment 2). */
  description: string | null;
  status: string | null;
  url: string | null;
  labels: string[];
  /** Usernames only (never an email or a source user id). */
  assignee: string | null;
  externalUpdatedAt: Date | null;
}

export interface ListBoardsResult {
  boards: ExternalBoardInput[];
  skipped: number;
}

export interface ListItemsResult {
  items: ExternalItemInput[];
  skipped: number;
  /** Cursor of the next page, or null when done. */
  next: string | null;
}

export interface BoardAdapter {
  provider: AdapterProvider;
  requiredTools: readonly string[];
  /** Whether listItems returns descriptions; when false, getItemDetails fetches them on demand. */
  listIncludesDescriptions: boolean;
  listBoards(session: BoardSession, limit: number): Promise<ListBoardsResult>;
  listItems(session: BoardSession, board: { externalId: string; url: string | null }, cursor: string | null): Promise<ListItemsResult>;
  /** Amendment 2: descriptions of the given items; null for an item whose details could not be read. */
  getItemDetails?(session: BoardSession, externalIds: string[]): Promise<Map<string, { description: string } | null>>;
}

export interface BoardAdapterRegistry {
  /** The first provider (clickup, linear, jira, github_issues) whose required tools are all listed, else `none`. */
  detect(tools: readonly { name: string }[]): BoardProvider;
  get(provider: BoardProvider): BoardAdapter | null;
}

/** A provider's response did not have the documented shape (maps to `protocol_error`). */
export class AdapterShapeError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'AdapterShapeError';
  }
}
