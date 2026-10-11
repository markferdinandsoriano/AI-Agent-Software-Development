import type { FakeTool } from './fake-server.ts';

/**
 * Test-only: tools named and shaped like the hosted ClickUp MCP server's, reproducing the recorded responses in
 * `apps/worker/src/boards/__fixtures__/clickup/` (hierarchy tree with `next_cursor`/`has_more`; filtered tasks with
 * `page`/`has_more`/`next_page`, 100 per page, `date_updated` as epoch-millisecond strings, no description; a task with
 * `include: ["description"]` carrying `markdown_description`). The data object is read on every call, so a test can
 * change it between syncs.
 */

export interface FakeClickUpTask {
  id: string;
  name: string;
  status?: string;
  description?: string;
  /** Epoch milliseconds. */
  updatedAt?: number;
  tags?: string[];
  assignees?: string[];
  customId?: string | null;
  url?: string;
}

export interface FakeClickUpList {
  id: string;
  name: string;
  space: string;
  folder?: string;
}

export interface FakeClickUpData {
  lists: FakeClickUpList[];
  /** Tasks by list id. */
  tasks: Record<string, FakeClickUpTask[]>;
  /** Spaces per hierarchy page (cursor pagination). Default 10. */
  spacesPerPage?: number;
  /** Task ids whose `clickup_get_task` fails. */
  failingTaskIds?: string[];
}

const TASKS_PER_PAGE = 100;

function slug(value: string): string {
  return value.toLowerCase().replace(/[^a-z0-9]+/g, '-');
}

function hierarchy(data: FakeClickUpData, cursor: unknown) {
  const spaces = [...new Set(data.lists.map((list) => list.space))];
  const perPage = data.spacesPerPage ?? 10;
  const start = typeof cursor === 'string' && /^\d+$/.test(cursor) ? Number(cursor) : 0;
  const page = spaces.slice(start, start + perPage);
  const children = page.map((space) => {
    const lists = data.lists.filter((list) => list.space === space);
    const folders = [...new Set(lists.flatMap((list) => (list.folder ? [list.folder] : [])))];
    return {
      id: `space-${slug(space)}`,
      name: space,
      type: 'space',
      children: [
        ...folders.map((folder) => ({
          id: `folder-${slug(folder)}`,
          name: folder,
          type: 'folder',
          children: lists.filter((list) => list.folder === folder).map((list) => ({ id: list.id, name: list.name, type: 'list', children: [] })),
        })),
        ...lists.filter((list) => !list.folder).map((list) => ({ id: list.id, name: list.name, type: 'list', children: [] })),
      ],
    };
  });
  const hasMore = start + perPage < spaces.length;
  return { hierarchy: { root: { id: '9000000001', name: 'Workspace', children } }, next_cursor: hasMore ? String(start + perPage) : null, has_more: hasMore, total_spaces: spaces.length };
}

function taskSummary(task: FakeClickUpTask, list: FakeClickUpList | undefined) {
  return {
    id: task.id,
    custom_id: task.customId ?? null,
    name: task.name,
    status: task.status ?? 'to do',
    url: task.url ?? `https://app.clickup.com/t/${task.id}`,
    priority: null,
    assignees: (task.assignees ?? []).map((username, index) => ({ id: 100 + index, username })),
    tags: (task.tags ?? []).map((name) => ({ name, tag_fg: '#000000', tag_bg: '#ffffff' })),
    due_date: null,
    date_updated: String(task.updatedAt ?? 1_790_000_000_000),
    date_closed: null,
    list: list ? { id: list.id, name: list.name } : null,
  };
}

export function clickupFakeTools(data: FakeClickUpData): FakeTool[] {
  const listOf = (id: string) => data.lists.find((list) => list.id === id);
  return [
    {
      name: 'clickup_get_workspace_hierarchy',
      title: 'Get workspace hierarchy',
      description: 'Spaces, folders and lists of the workspace.',
      readOnly: true,
      inputSchema: { type: 'object', properties: { cursor: { type: 'string' }, max_depth: { type: 'number' } } },
      handler: (args) => hierarchy(data, args.cursor),
    },
    {
      name: 'clickup_filter_tasks',
      title: 'Filter tasks',
      description: 'Tasks matching filters, 100 per page.',
      readOnly: true,
      inputSchema: {
        type: 'object',
        properties: { list_ids: { type: 'array', items: { type: 'string' } }, page: { type: 'number' }, order_by: { type: 'string' }, include_closed: { type: 'boolean' } },
      },
      handler: (args) => {
        const listIds = Array.isArray(args.list_ids) ? (args.list_ids as unknown[]).map(String) : [];
        const page = typeof args.page === 'number' ? args.page : 0;
        const all = listIds
          .flatMap((id) => (data.tasks[id] ?? []).map((task) => taskSummary(task, listOf(id))))
          .sort((a, b) => Number(b.date_updated) - Number(a.date_updated));
        const tasks = all.slice(page * TASKS_PER_PAGE, (page + 1) * TASKS_PER_PAGE);
        const hasMore = (page + 1) * TASKS_PER_PAGE < all.length;
        return { tasks, count: tasks.length, page, has_more: hasMore, next_page: hasMore ? page + 1 : null };
      },
    },
    {
      name: 'clickup_get_task',
      title: 'Get task',
      description: 'One task, optionally with its description.',
      readOnly: true,
      inputSchema: { type: 'object', properties: { task_id: { type: 'string' }, include: { type: 'array', items: { type: 'string' } } }, required: ['task_id'] },
      handler: (args) => {
        const id = String(args.task_id);
        if (data.failingTaskIds?.includes(id)) throw new Error('Task not available');
        for (const [listId, tasks] of Object.entries(data.tasks)) {
          const task = tasks.find((candidate) => candidate.id === id);
          if (!task) continue;
          const withDescription = Array.isArray(args.include) && (args.include as unknown[]).includes('description');
          const summary = taskSummary(task, listOf(listId));
          return {
            ...summary,
            ...(withDescription ? { markdown_description: task.description ?? '', text_content: task.description ?? '' } : {}),
            assignees: (task.assignees ?? []).map((username, index) => ({ id: 100 + index, username, email: `${slug(username)}@example.com` })),
            creator: { id: 1, username: 'Creator' },
          };
        }
        throw new Error('Task not found');
      },
    },
    {
      name: 'clickup_create_task',
      title: 'Create task',
      description: 'Creates a task in a list.',
      readOnly: false,
      destructive: false,
      inputSchema: { type: 'object', properties: { list_id: { type: 'string' }, name: { type: 'string' } }, required: ['list_id', 'name'] },
      handler: () => {
        throw new Error('The fake server does not create tasks');
      },
    },
  ];
}
