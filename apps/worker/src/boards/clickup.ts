import { isMcpError } from '@aico/mcp-client';
import { BOARD_PROVIDER_REQUIRED_TOOLS } from '@aico/shared';
import { z } from 'zod';
import { mapLimit, parseDate } from './normalize.ts';
import { AdapterShapeError, type BoardAdapter, type ExternalBoardInput, type ExternalItemInput } from './types.ts';

/**
 * ClickUp's hosted MCP server, pinned by the recorded responses in `__fixtures__/clickup/` (Amendment 2): boards are
 * lists, found in the workspace hierarchy (under a folder or directly under a space; spaces paginate with
 * `next_cursor`/`has_more`); items come from `clickup_filter_tasks` (100 per page, `page`/`has_more`/`next_page`, no
 * description); descriptions from `clickup_get_task` with `include: ["description"]` (`markdown_description`).
 *
 * The argument names (`cursor`, `list_ids`, `page`, `order_by`, `include_closed`, `task_id`, `include`) were checked
 * against the hosted server's published tool input schemas on 2026-10-11; the fixture tests pin the response shapes,
 * so a vendor change fails a test rather than corrupting a snapshot.
 */

const MAX_HIERARCHY_PAGES = 20;
const DETAIL_CONCURRENCY = 4;

const id = z.union([z.string().min(1).max(200), z.number().int()]).transform(String);

interface HierarchyNode {
  id: string;
  name: string;
  type?: string | undefined;
  children?: unknown[] | undefined;
}
const nodeSchema: z.ZodType<HierarchyNode> = z.object({
  id,
  name: z.string(),
  type: z.string().optional(),
  children: z.array(z.unknown()).optional(),
});

const hierarchySchema = z.object({
  hierarchy: z.object({ root: nodeSchema }),
  next_cursor: z.string().nullable().optional(),
  has_more: z.boolean().optional(),
});

const taskSchema = z.object({
  id: z.string().min(1).max(200),
  custom_id: z.string().nullable().optional(),
  name: z.string(),
  status: z.union([z.string(), z.object({ status: z.string() })]).nullable().optional(),
  url: z.string().nullable().optional(),
  tags: z.array(z.object({ name: z.string() })).nullable().optional(),
  assignees: z.array(z.object({ username: z.string().nullable().optional() })).nullable().optional(),
  date_updated: z.union([z.string(), z.number()]).nullable().optional(),
});

const filterTasksSchema = z.object({
  tasks: z.array(z.unknown()),
  page: z.number().int().optional(),
  has_more: z.boolean().optional(),
  next_page: z.union([z.number().int(), z.string()]).nullable().optional(),
});

const taskDetailSchema = z.object({
  id: z.string(),
  markdown_description: z.string().nullable().optional(),
  text_content: z.string().nullable().optional(),
  description: z.string().nullable().optional(),
});

function walk(node: HierarchyNode, ancestors: string[], boards: ExternalBoardInput[], counter: { skipped: number }, depth: number): void {
  for (const child of node.children ?? []) {
    const parsed = nodeSchema.safeParse(child);
    if (!parsed.success) {
      counter.skipped++;
      continue;
    }
    const entry = parsed.data;
    if (entry.type === 'list') {
      boards.push({ externalId: entry.id, name: entry.name, path: ancestors.length > 0 ? ancestors.join(' / ') : null, url: null });
    } else if (depth < 4) {
      walk(entry, [...ancestors, entry.name], boards, counter, depth + 1);
    }
  }
}

function toItem(task: z.infer<typeof taskSchema>): ExternalItemInput {
  const status = typeof task.status === 'string' ? task.status : (task.status?.status ?? null);
  const usernames = (task.assignees ?? []).flatMap((assignee) => (assignee.username ? [assignee.username] : []));
  return {
    externalId: task.id,
    key: task.custom_id ?? task.id,
    title: task.name,
    description: null,
    status,
    url: task.url ?? null,
    labels: (task.tags ?? []).map((tag) => tag.name),
    assignee: usernames.length > 0 ? usernames.join(', ') : null,
    externalUpdatedAt: parseDate(task.date_updated),
  };
}

export const clickupAdapter: BoardAdapter = {
  provider: 'clickup',
  requiredTools: BOARD_PROVIDER_REQUIRED_TOOLS.clickup,
  listIncludesDescriptions: false,

  async listBoards(session, limit) {
    const boards: ExternalBoardInput[] = [];
    const counter = { skipped: 0 };
    let cursor: string | null = null;
    for (let page = 0; page < MAX_HIERARCHY_PAGES && boards.length < limit; page++) {
      const raw = await session.callTool('clickup_get_workspace_hierarchy', cursor === null ? {} : { cursor });
      const parsed = hierarchySchema.safeParse(raw);
      if (!parsed.success) throw new AdapterShapeError('Unexpected ClickUp hierarchy response');
      walk(parsed.data.hierarchy.root, [], boards, counter, 0);
      if (!parsed.data.has_more || !parsed.data.next_cursor) break;
      cursor = parsed.data.next_cursor;
    }
    return { boards: boards.slice(0, limit), skipped: counter.skipped };
  },

  async listItems(session, board, cursor) {
    const page = cursor !== null && /^\d{1,6}$/.test(cursor) ? Number(cursor) : 0;
    const raw = await session.callTool('clickup_filter_tasks', { list_ids: [board.externalId], page, order_by: 'updated', include_closed: true });
    const parsed = filterTasksSchema.safeParse(raw);
    if (!parsed.success) throw new AdapterShapeError('Unexpected ClickUp task list response');
    const items: ExternalItemInput[] = [];
    let skipped = 0;
    for (const entry of parsed.data.tasks) {
      const task = taskSchema.safeParse(entry);
      if (!task.success) {
        skipped++;
        continue;
      }
      items.push(toItem(task.data));
    }
    const nextPage = parsed.data.next_page ?? page + 1;
    const next = parsed.data.has_more && /^\d{1,6}$/.test(String(nextPage)) && Number(nextPage) > page ? String(nextPage) : null;
    return { items, skipped, next };
  },

  async getItemDetails(session, externalIds) {
    const results = await mapLimit(externalIds, DETAIL_CONCURRENCY, async (externalId) => {
      try {
        const raw = await session.callTool('clickup_get_task', { task_id: externalId, include: ['description'] });
        const parsed = taskDetailSchema.safeParse(raw);
        if (!parsed.success || parsed.data.id !== externalId) return [externalId, null] as const;
        const description = parsed.data.markdown_description ?? parsed.data.text_content ?? parsed.data.description ?? '';
        return [externalId, { description }] as const;
      } catch (error) {
        // A task the server cannot return fails alone; a broken session or credential fails the job.
        if (isMcpError(error) && error.kind === 'tool') return [externalId, null] as const;
        throw error;
      }
    });
    return new Map(results);
  },
};
