import { type FakeClickUpData, type FakeMcpServer, clickupFakeTools, startFakeMcpServer } from '@aico/mcp-client/testing';
import { createCompany, createProject } from '@aico/orchestration/testing';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { createBearerConnection, createOrg, enqueue, testContext, testLane, testPrisma } from './test-helpers.ts';

const prisma = testPrisma();
const TOKEN = 'pk_board_sync_token_01';
const servers: FakeMcpServer[] = [];
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});
afterAll(() => prisma.$disconnect());

const DAY = 86_400_000;
function workspace(taskCount: number): FakeClickUpData {
  return {
    lists: [
      { id: 'L1', name: 'Backlog', space: 'Product', folder: 'Engineering' },
      { id: 'L2', name: 'Ideas', space: 'Marketing' },
    ],
    tasks: {
      L1: Array.from({ length: taskCount }, (_, i) => ({
        id: `t${i + 1}`,
        name: `Task ${i + 1}`,
        status: i % 2 ? 'to do' : 'in progress',
        description: `Description of task ${i + 1}`,
        updatedAt: 1_790_000_000_000 - i * DAY,
        tags: ['backend'],
        assignees: ['dana'],
      })),
      L2: [],
    },
  };
}

/** A connected ClickUp connection whose boards were discovered; returns the board L1. */
async function connected(data: FakeClickUpData, orgArg?: { organizationId: string; userId: string }) {
  const server = await startFakeMcpServer({ tools: clickupFakeTools(data), requireToken: TOKEN });
  servers.push(server);
  const ctx = testContext(prisma);
  const org = orgArg ?? (await createOrg(prisma));
  const conn = await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });
  const lane = testLane(ctx);
  await lane.drain();
  const board = await prisma.externalBoard.findFirstOrThrow({ where: { connectionId: conn.id, externalId: 'L1' } });
  const sync = async () => {
    await enqueue(prisma, ctx, org.organizationId, { kind: 'board_sync', connectionId: conn.id, boardId: board.id });
    await lane.drain();
    return prisma.externalBoard.findUniqueOrThrow({ where: { id: board.id } });
  };
  return { server, ctx, org, conn, board, lane, sync };
}

describe('board_sync of one board (REQ-18)', () => {
  it('inserts the items with list-level fields only, then marks an item gone from the source as removed (AC-24)', async () => {
    const data = workspace(3);
    const { sync, board } = await connected(data);
    const first = await sync();
    expect(first).toMatchObject({ syncStatus: 'ok', syncDetail: null, itemCount: 3 });
    expect(first.lastSyncedAt).not.toBeNull();
    const items = await prisma.externalItem.findMany({ where: { boardId: board.id }, orderBy: { externalId: 'asc' } });
    expect(items[0]).toMatchObject({
      organizationId: board.organizationId,
      externalId: 't1',
      key: 't1',
      title: 'Task 1',
      description: '',
      detailsFetchedAt: null,
      detailsFailed: false,
      status: 'in progress',
      url: 'https://app.clickup.com/t/t1',
      labels: ['backend'],
      assignee: 'dana',
      externalUpdatedAt: new Date(1_790_000_000_000),
      removedAt: null,
    });

    data.tasks.L1 = data.tasks.L1!.filter((task) => task.id !== 't2');
    const second = await sync();
    expect(second).toMatchObject({ syncStatus: 'ok', itemCount: 2 });
    const removed = await prisma.externalItem.findFirstOrThrow({ where: { boardId: board.id, externalId: 't2' } });
    expect(removed.removedAt).not.toBeNull();

    // Seen again: no longer removed.
    data.tasks.L1!.push({ id: 't2', name: 'Task 2 again', updatedAt: 1_790_000_000_000 });
    const third = await sync();
    expect(third.itemCount).toBe(3);
    expect(await prisma.externalItem.findFirstOrThrow({ where: { boardId: board.id, externalId: 't2' } })).toMatchObject({ removedAt: null, title: 'Task 2 again' });
  });

  it('F2: purges tombstones removed over 30 days ago, keeps younger ones and live items', async () => {
    const data = workspace(4);
    const { sync, board } = await connected(data);
    await sync();
    data.tasks.L1 = data.tasks.L1!.filter((task) => task.id !== 't3' && task.id !== 't4');
    await sync();
    await prisma.externalItem.updateMany({ where: { boardId: board.id, externalId: 't3' }, data: { removedAt: new Date(Date.now() - 31 * DAY) } });
    await prisma.externalItem.updateMany({ where: { boardId: board.id, externalId: 't4' }, data: { removedAt: new Date(Date.now() - 29 * DAY) } });
    expect(await sync()).toMatchObject({ syncStatus: 'ok', itemCount: 2 });
    const left = await prisma.externalItem.findMany({ where: { boardId: board.id }, orderBy: { externalId: 'asc' }, select: { externalId: true, removedAt: true } });
    expect(left.map((item) => [item.externalId, item.removedAt !== null])).toEqual([
      ['t1', false],
      ['t2', false],
      ['t4', true],
    ]);
  });

  it('stops at 1,000 items: partial, and nothing is marked removed (AC-24)', async () => {
    const data = workspace(3);
    const { sync, board } = await connected(data);
    expect((await sync()).itemCount).toBe(3);
    // 1,005 newer tasks replace the three: the sync stops at 1,000 and cannot tell what is gone.
    data.tasks.L1 = Array.from({ length: 1_005 }, (_, i) => ({ id: `n${i}`, name: `New ${i}`, updatedAt: 1_795_000_000_000 - i * 1000 }));
    const capped = await sync();
    expect(capped).toMatchObject({ syncStatus: 'partial', syncDetail: 'Showing the 1,000 most recently updated', itemCount: 1_003 });
    expect(await prisma.externalItem.count({ where: { boardId: board.id, removedAt: { not: null } } })).toBe(0);
    expect(await prisma.externalItem.count({ where: { boardId: board.id, externalId: { in: ['n1003', 'n1004'] } } })).toBe(0);
  });

  it('skips and counts malformed entries, stores only https URLs, strips NUL characters (AC-27)', async () => {
    const data = workspace(2);
    data.tasks.L1![0]!.url = 'javascript:alert(1)';
    data.tasks.L1![1]!.name = 'Hostile\u0000 title\nwith a newline';
    const { sync, board, server } = await connected(data);
    // One entry without an id among the recorded shape.
    const tools = clickupFakeTools(data).map((tool) =>
      tool.name === 'clickup_filter_tasks'
        ? { ...tool, handler: (args: Record<string, unknown>) => {
            const result = clickupFakeTools(data)[1]!.handler!(args) as { tasks: unknown[] };
            return { ...result, tasks: [...result.tasks, { name: 'no id' }] };
          } }
        : tool,
    );
    server.setTools(tools);
    const synced = await sync();
    expect(synced).toMatchObject({ syncStatus: 'partial', syncDetail: '1 entry skipped', itemCount: 2 });
    const items = await prisma.externalItem.findMany({ where: { boardId: board.id }, orderBy: { externalId: 'asc' } });
    expect(items[0]?.url).toBeNull();
    expect(items[1]?.title).toBe('Hostile title with a newline');
  });

  it('a failing sync leaves the snapshot and shows error with the code; a credential failure also fails the connection', async () => {
    const data = workspace(2);
    const { sync, board, conn, server } = await connected(data);
    await sync();
    server.setRequireToken('another-token-entirely');
    const failed = await sync();
    expect(failed).toMatchObject({ syncStatus: 'error', syncDetail: 'auth_rejected', itemCount: 2 });
    expect(await prisma.externalItem.count({ where: { boardId: board.id, removedAt: null } })).toBe(2);
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'auth_rejected' });
  });
});

describe('board discovery (REQ-17)', () => {
  it('deletes boards no longer returned; imported projects keep their snapshots (A-10, AC-23)', async () => {
    const company = await createCompany(prisma);
    const data = workspace(2);
    const { sync, board, ctx, conn, lane, org } = await connected(data, company);
    await sync();
    const item = await prisma.externalItem.findFirstOrThrow({ where: { boardId: board.id, externalId: 't1' } });
    const { project } = await createProject(prisma, { organizationId: company.organizationId, userId: company.userId, ceoId: company.ceo.id, queue: ctx.queue });
    const imported = await prisma.projectImport.create({
      data: {
        organizationId: company.organizationId,
        projectId: project.id,
        connectionId: conn.id,
        provider: 'clickup',
        connectionName: conn.name,
        boardName: board.name,
        boardExternalId: board.externalId,
        importedById: company.userId,
        idempotencyKey: crypto.randomUUID(),
        requestHash: 'x',
        items: { create: [{ position: 1, externalItemId: item.id, key: item.key, title: item.title, url: item.url }] },
      },
    });

    data.lists = data.lists.filter((list) => list.id !== 'L1');
    await enqueue(prisma, ctx, org.organizationId, { kind: 'board_sync', connectionId: conn.id, boardId: null });
    await lane.drain();
    expect((await prisma.externalBoard.findMany({ where: { connectionId: conn.id } })).map((b) => b.externalId)).toEqual(['L2']);
    expect(await prisma.externalItem.count({ where: { boardId: board.id } })).toBe(0);
    const kept = await prisma.projectImportItem.findFirstOrThrow({ where: { importId: imported.id } });
    expect(kept).toMatchObject({ externalItemId: null, title: 'Task 1', url: 'https://app.clickup.com/t/t1' });
  });

  it('keeps at most 50 boards', async () => {
    const data: FakeClickUpData = { lists: Array.from({ length: 60 }, (_, i) => ({ id: `L${i}`, name: `List ${i}`, space: `Space ${i % 3}` })), tasks: {} };
    const { conn } = await connected({ ...data, tasks: { L0: [] } });
    expect(await prisma.externalBoard.count({ where: { connectionId: conn.id } })).toBe(50);
  });
});

describe('item_details (Amendment 2)', () => {
  it('fetches descriptions of the requested items; one the server refuses is marked failed; the board announces it', async () => {
    const data = workspace(3);
    data.failingTaskIds = ['t3'];
    const { sync, board, ctx, conn, lane, org } = await connected(data);
    await sync();
    const items = await prisma.externalItem.findMany({ where: { boardId: board.id }, orderBy: { externalId: 'asc' } });
    const request = await prisma.externalItemDetailRequest.create({
      data: { organizationId: org.organizationId, connectionId: conn.id, boardId: board.id, itemIds: items.map((item) => item.id), requestedById: org.userId },
    });
    await enqueue(prisma, ctx, org.organizationId, { kind: 'item_details', connectionId: conn.id, boardId: board.id, requestId: request.id });
    await lane.drain();
    const after = await prisma.externalItem.findMany({ where: { boardId: board.id }, orderBy: { externalId: 'asc' } });
    expect(after.map((item) => [item.externalId, item.description, item.detailsFailed, item.detailsFetchedAt !== null])).toEqual([
      ['t1', 'Description of task 1', false, true],
      ['t2', 'Description of task 2', false, true],
      ['t3', '', true, true],
    ]);
    expect((await prisma.externalBoard.findUniqueOrThrow({ where: { id: board.id } })).detailsFetchedAt).not.toBeNull();

    // A list sync keeps fetched descriptions; an item changed at the source needs its details again.
    data.tasks.L1![0]!.updatedAt = 1_791_000_000_000;
    await sync();
    const resynced = await prisma.externalItem.findMany({ where: { boardId: board.id }, orderBy: { externalId: 'asc' } });
    expect(resynced[0]).toMatchObject({ description: 'Description of task 1', detailsFetchedAt: null });
    expect(resynced[1]).toMatchObject({ description: 'Description of task 2' });
    expect(resynced[1]?.detailsFetchedAt).not.toBeNull();
  });

  it('a disabled connection is not contacted: the requested items are marked failed so the import can go ahead', async () => {
    const data = workspace(1);
    const { sync, board, ctx, conn, lane, org, server } = await connected(data);
    await sync();
    const item = await prisma.externalItem.findFirstOrThrow({ where: { boardId: board.id } });
    await prisma.mcpConnection.update({ where: { id: conn.id }, data: { status: 'disabled' } });
    const before = server.requests.length;
    const request = await prisma.externalItemDetailRequest.create({ data: { organizationId: org.organizationId, connectionId: conn.id, boardId: board.id, itemIds: [item.id], requestedById: org.userId } });
    await enqueue(prisma, ctx, org.organizationId, { kind: 'item_details', connectionId: conn.id, boardId: board.id, requestId: request.id });
    await lane.drain();
    expect(server.requests.length).toBe(before);
    expect(await prisma.externalItem.findUniqueOrThrow({ where: { id: item.id } })).toMatchObject({ detailsFailed: true });
  });
});
