import { BOARD_PROVIDER_REQUIRED_TOOLS } from '@aico/shared';
import { z } from 'zod';
import { parseDate } from './normalize.ts';
import { AdapterShapeError, type BoardAdapter, type ExternalItemInput } from './types.ts';

/**
 * Linear's hosted MCP server, from its documented tools (`list_teams`, `list_issues`). NOT RECORDED: no response of the
 * real server pins these shapes yet, so `BOARD_PROVIDER_META.linear.importSupported` is false and the registry neither
 * detects nor serves this adapter until fixtures are recorded (REQ-21). Teams are boards; issues carry descriptions.
 */

const teamSchema = z.object({ id: z.string().min(1).max(200), name: z.string(), key: z.string().nullable().optional() });
const named = z.union([z.string(), z.object({ name: z.string().nullable().optional(), displayName: z.string().nullable().optional() })]);
const issueSchema = z.object({
  id: z.string().min(1).max(200),
  identifier: z.string().nullable().optional(),
  title: z.string(),
  description: z.string().nullable().optional(),
  status: named.nullable().optional(),
  state: named.nullable().optional(),
  url: z.string().nullable().optional(),
  labels: z.array(named).nullable().optional(),
  assignee: named.nullable().optional(),
  updatedAt: z.string().nullable().optional(),
});
const pageInfoSchema = z.object({ hasNextPage: z.boolean().optional(), endCursor: z.string().nullable().optional() });

const nameOf = (value: z.infer<typeof named> | null | undefined): string | null =>
  value === null || value === undefined ? null : typeof value === 'string' ? value : (value.name ?? value.displayName ?? null);

/** An array, or the first array-valued field among `keys` of an object. */
export function listIn(raw: unknown, keys: readonly string[]): unknown[] | null {
  if (Array.isArray(raw)) return raw;
  if (raw && typeof raw === 'object') {
    for (const key of keys) {
      const value = (raw as Record<string, unknown>)[key];
      if (Array.isArray(value)) return value;
    }
  }
  return null;
}

export const linearAdapter: BoardAdapter = {
  provider: 'linear',
  requiredTools: BOARD_PROVIDER_REQUIRED_TOOLS.linear,
  listIncludesDescriptions: true,

  async listBoards(session, limit) {
    const list = listIn(await session.callTool('list_teams', {}), ['teams', 'nodes', 'data']);
    if (!list) throw new AdapterShapeError('Unexpected Linear team list response');
    let skipped = 0;
    const boards = list.flatMap((entry) => {
      const team = teamSchema.safeParse(entry);
      if (!team.success) {
        skipped++;
        return [];
      }
      return [{ externalId: team.data.id, name: team.data.name, path: team.data.key ?? null, url: null }];
    });
    return { boards: boards.slice(0, limit), skipped };
  },

  async listItems(session, board, cursor) {
    const raw = await session.callTool('list_issues', { team: board.externalId, limit: 100, orderBy: 'updatedAt', includeArchived: false, ...(cursor ? { after: cursor } : {}) });
    const list = listIn(raw, ['issues', 'nodes', 'data']);
    if (!list) throw new AdapterShapeError('Unexpected Linear issue list response');
    let skipped = 0;
    const items: ExternalItemInput[] = [];
    for (const entry of list) {
      const issue = issueSchema.safeParse(entry);
      if (!issue.success) {
        skipped++;
        continue;
      }
      const data = issue.data;
      items.push({
        externalId: data.id,
        key: data.identifier ?? null,
        title: data.title,
        description: data.description ?? '',
        status: nameOf(data.status ?? data.state),
        url: data.url ?? null,
        labels: (data.labels ?? []).flatMap((label) => {
          const name = nameOf(label);
          return name ? [name] : [];
        }),
        assignee: nameOf(data.assignee),
        externalUpdatedAt: parseDate(data.updatedAt),
      });
    }
    const pageInfo = pageInfoSchema.safeParse(raw && typeof raw === 'object' && !Array.isArray(raw) ? (raw as Record<string, unknown>).pageInfo : undefined);
    const next = pageInfo.success && pageInfo.data.hasNextPage && pageInfo.data.endCursor ? pageInfo.data.endCursor : null;
    return { items, skipped, next };
  },
};
