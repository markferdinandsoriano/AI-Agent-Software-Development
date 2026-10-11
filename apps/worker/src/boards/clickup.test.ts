import { readFileSync } from 'node:fs';
import { McpError } from '@aico/mcp-client';
import { describe, expect, it } from 'vitest';
import { clickupAdapter } from './clickup.ts';
import { stubSession } from './test-session.ts';

const fixture = (name: string): unknown => JSON.parse(readFileSync(new URL(`./__fixtures__/clickup/${name}.json`, import.meta.url), 'utf8'));
const hierarchy = fixture('get_workspace_hierarchy');
const filterTasks = fixture('filter_tasks') as { tasks: Record<string, unknown>[]; has_more: boolean; next_page: number | null; page: number };
const taskWithDescription = fixture('get_task_with_description');

describe('ClickUp adapter (recorded responses)', () => {
  it('lists boards from the hierarchy: lists under folders and directly under spaces, with their path', async () => {
    const session = stubSession({ clickup_get_workspace_hierarchy: () => hierarchy });
    const result = await clickupAdapter.listBoards(session, 50);
    expect(result).toEqual({
      skipped: 0,
      boards: [
        { externalId: '901615850084', name: 'List One', path: 'Space A / 🏗️ Folder One', url: null },
        { externalId: '901615181802', name: 'List Two', path: 'Space A / 🏗️ Folder One', url: null },
        { externalId: '901615726175', name: '🧑🏻‍💻 List In Space', path: 'Space A', url: null },
        { externalId: '901615806947', name: 'List Three', path: 'Space B', url: null },
      ],
    });
    expect(session.calls).toEqual([{ name: 'clickup_get_workspace_hierarchy', args: {} }]);
  });

  it('follows the hierarchy cursor and stops at the board limit', async () => {
    const pages = [
      { ...(hierarchy as object), has_more: true, next_cursor: 'c2' },
      { hierarchy: { root: { id: 'w', name: 'Workspace', children: [{ id: 's9', name: 'Space Z', type: 'space', children: [{ id: 'l9', name: 'List Z', type: 'list', children: [] }] }] } }, has_more: false, next_cursor: null },
    ];
    const session = stubSession({ clickup_get_workspace_hierarchy: (args) => (args.cursor === 'c2' ? pages[1] : pages[0]) });
    const all = await clickupAdapter.listBoards(session, 50);
    expect(all.boards.map((board) => board.externalId)).toContain('l9');
    expect(session.calls[1]).toEqual({ name: 'clickup_get_workspace_hierarchy', args: { cursor: 'c2' } });
    const capped = await clickupAdapter.listBoards(stubSession({ clickup_get_workspace_hierarchy: () => pages[0] }), 2);
    expect(capped.boards).toHaveLength(2);
  });

  it('skips and counts a malformed hierarchy entry; an unrecognized response is a shape error', async () => {
    const broken = structuredClone(hierarchy) as { hierarchy: { root: { children: unknown[] } } };
    broken.hierarchy.root.children.push({ name: 'no id', type: 'space' });
    const result = await clickupAdapter.listBoards(stubSession({ clickup_get_workspace_hierarchy: () => broken }), 50);
    expect(result.skipped).toBe(1);
    expect(result.boards).toHaveLength(4);
    await expect(clickupAdapter.listBoards(stubSession({ clickup_get_workspace_hierarchy: () => ({ spaces: [] }) }), 50)).rejects.toMatchObject({ name: 'AdapterShapeError' });
  });

  it('maps tasks to items without descriptions, usernames only', async () => {
    const session = stubSession({ clickup_filter_tasks: () => filterTasks });
    const result = await clickupAdapter.listItems(session, { externalId: '901615409128', url: null }, null);
    expect(session.calls).toEqual([{ name: 'clickup_filter_tasks', args: { list_ids: ['901615409128'], page: 0, order_by: 'updated', include_closed: true } }]);
    expect(result.skipped).toBe(0);
    expect(result.next).toBeNull();
    expect(result.items[0]).toEqual({
      externalId: '86d3xn36j',
      key: '86d3xn36j',
      title: 'Make document upload required during onboarding',
      description: null,
      status: 'for discussion',
      url: 'https://app.clickup.com/t/86d3xn36j',
      labels: [],
      assignee: 'Redacted User One, Redacted User Two',
      externalUpdatedAt: new Date(1790170862848),
    });
    expect(result.items[1]?.status).toBe('complete');
    expect(JSON.stringify(result)).not.toContain('312715603');
  });

  it('threads the page cursor, counts malformed tasks and keeps non-https URLs for the sync to drop', async () => {
    const page0 = { ...filterTasks, tasks: [...filterTasks.tasks, { name: 'missing id' }, { ...filterTasks.tasks[0], id: 'x1', url: 'javascript:alert(1)' }], has_more: true, next_page: 1 };
    const session = stubSession({ clickup_filter_tasks: (args) => (args.page === 1 ? { ...filterTasks, page: 1 } : page0) });
    const first = await clickupAdapter.listItems(session, { externalId: 'l1', url: null }, null);
    expect(first.next).toBe('1');
    expect(first.skipped).toBe(1);
    expect(first.items.find((item) => item.externalId === 'x1')?.url).toBe('javascript:alert(1)');
    const second = await clickupAdapter.listItems(session, { externalId: 'l1', url: null }, first.next);
    expect(session.calls[1]?.args.page).toBe(1);
    expect(second.next).toBeNull();
  });

  it('fetches descriptions with clickup_get_task; a task the server refuses fails alone', async () => {
    const session = stubSession({
      clickup_get_task: (args) => {
        if (args.task_id === 'gone') throw new McpError('tool', 'The tool returned an error');
        return taskWithDescription;
      },
    });
    const details = await clickupAdapter.getItemDetails!(session, ['86d3xn36j', 'gone']);
    expect(details.get('86d3xn36j')).toEqual({ description: 'Remove the skip option from onboarding; uploading the documents is required.' });
    expect(details.get('gone')).toBeNull();
    expect(session.calls[0]).toEqual({ name: 'clickup_get_task', args: { task_id: '86d3xn36j', include: ['description'] } });
  });

  it('a session failure during details fails the whole fetch', async () => {
    const session = stubSession({ clickup_get_task: () => { throw new McpError('auth', 'The server refused the credentials'); } });
    await expect(clickupAdapter.getItemDetails!(session, ['a'])).rejects.toMatchObject({ kind: 'auth' });
  });
});
