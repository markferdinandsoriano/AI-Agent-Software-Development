import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { enqueueResponseSchema, errorResponseSchema, externalBoardListResponseSchema, externalItemListResponseSchema, type ExternalItem } from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';
import { addBearerConnection, integrationJobs, markConnected, seedBoard, seedItems } from '../../../test/integrations.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const errorOf = (body: unknown) => errorResponseSchema.parse(body).error;

function inject(session: TestSession, method: 'GET' | 'POST', url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, headers: authed(session.cookie), ...(payload ? { payload } : {}) });
}

async function connectedBoard(owner: TestSession) {
  const connection = await addBearerConnection(app, owner);
  await markConnected(owner.organizationId, connection.id);
  await testPrisma.job.updateMany({ where: { payload: { path: ['connectionId'], equals: connection.id } }, data: { status: 'done' } });
  const board = await seedBoard(owner.organizationId, connection.id);
  return { connection, board };
}

async function items(session: TestSession, boardId: string, query = '') {
  const response = await inject(session, 'GET', `/api/v1/external-boards/${boardId}/items${query}`);
  expect(response.statusCode, response.body).toBe(200);
  return externalItemListResponseSchema.parse(response.json());
}

describe('external boards (REQ-17, REQ-18)', () => {
  it('lists a connection’s boards to any member; another organization’s connection is not found', async () => {
    const owner = await signUp(app);
    const { connection, board } = await connectedBoard(owner);
    const second = await seedBoard(owner.organizationId, connection.id, { name: 'A first by name', url: null, syncStatus: 'never', lastSyncedAt: null });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const list = externalBoardListResponseSchema.parse((await inject(viewer, 'GET', `/api/v1/external-boards?connectionId=${connection.id}`)).json());
    expect(list.items.map((b) => b.id)).toEqual([second.id, board.id]);
    expect(list.items[0]).toMatchObject({ connectionId: connection.id, url: null, syncStatus: 'never', lastSyncedAt: null, itemCount: 0 });
    const outsider = await signUp(app, { organizationName: 'Other' });
    expect((await inject(outsider, 'GET', `/api/v1/external-boards?connectionId=${connection.id}`)).statusCode).toBe(404);
    expect((await inject(owner, 'GET', `/api/v1/external-boards?connectionId=${randomUUID()}`)).statusCode).toBe(404);
    expect((await inject(owner, 'GET', '/api/v1/external-boards')).statusCode).toBe(400);
  });

  it('queues one item sync per board while one is pending, audited; refuses viewers and disabled connections (REQ-43)', async () => {
    const owner = await signUp(app);
    const { connection, board } = await connectedBoard(owner);
    const first = await inject(owner, 'POST', `/api/v1/external-boards/${board.id}/sync`);
    expect(first.statusCode).toBe(202);
    expect(enqueueResponseSchema.parse(first.json())).toEqual({ enqueued: true });
    expect(enqueueResponseSchema.parse((await inject(owner, 'POST', `/api/v1/external-boards/${board.id}/sync`)).json())).toEqual({ enqueued: false });
    const jobs = await integrationJobs(connection.id, 'board_sync');
    expect(jobs.map((job) => job.payload)).toEqual([{ connectionId: connection.id, boardId: board.id }]);
    const audit = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: 'external_board.sync_requested' } });
    expect(audit).toHaveLength(2);
    expect(audit[0]).toMatchObject({ targetType: 'external_board', targetId: board.id });
    expect(audit[0]!.metadata).toMatchObject({ boardId: board.id, connectionId: connection.id, provider: 'clickup', enqueued: true });

    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await inject(viewer, 'POST', `/api/v1/external-boards/${board.id}/sync`)).statusCode).toBe(403);
    await testPrisma.mcpConnection.update({ where: { id: connection.id }, data: { status: 'disabled' } });
    const disabled = await inject(owner, 'POST', `/api/v1/external-boards/${board.id}/sync`);
    expect(disabled.statusCode).toBe(409);
    expect(errorOf(disabled.json()).details).toEqual({ reason: 'connection_disabled' });
    const outsider = await signUp(app, { organizationName: 'Other' });
    expect((await inject(outsider, 'POST', `/api/v1/external-boards/${board.id}/sync`)).statusCode).toBe(404);
  });
});

describe('external items (REQ-19, AC-26)', () => {
  it('walks 120 items in (externalUpdatedAt DESC NULLS LAST, id DESC) order with a stable keyset cursor', async () => {
    const owner = await signUp(app);
    const { board } = await connectedBoard(owner);
    // Ties on the timestamp and null timestamps are the hard cases for the cursor.
    const rows = Array.from({ length: 120 }, (_, i) => ({
      organizationId: owner.organizationId,
      boardId: board.id,
      externalId: `t-${i}`,
      title: `Ticket ${i}`,
      externalUpdatedAt: i % 7 === 0 ? null : new Date(Date.UTC(2026, 9, 1, 0, Math.floor(i / 3))),
      syncedAt: new Date(),
      detailsFetchedAt: new Date(),
    }));
    await testPrisma.externalItem.createMany({ data: rows });
    const all = await testPrisma.externalItem.findMany({ where: { boardId: board.id }, select: { id: true, externalUpdatedAt: true } });
    const expected = [...all]
      .sort((a, b) => {
        const at = a.externalUpdatedAt?.getTime() ?? -Infinity;
        const bt = b.externalUpdatedAt?.getTime() ?? -Infinity;
        return bt - at || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0);
      })
      .map((row) => row.id);
    const seen: string[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page = await items(owner, board.id, cursor ? `?cursor=${encodeURIComponent(cursor)}` : '');
      seen.push(...page.items.map((item) => item.id));
      cursor = page.nextCursor;
      pages += 1;
    } while (cursor && pages < 10);
    expect(pages).toBe(3);
    expect(seen).toEqual(expected);
    expect(new Set(seen).size).toBe(120);
    expect((await inject(owner, 'GET', `/api/v1/external-boards/${board.id}/items?cursor=garbage`)).statusCode).toBe(400);
  });

  it('searches title and key case-insensitively with %, _ and \\ matched literally; filters status; lists statuses (AC-26)', async () => {
    const owner = await signUp(app);
    const { board } = await connectedBoard(owner);
    const [eng142, percent, underscore, backslash, plain, removed] = await seedItems(owner.organizationId, board.id, [
      { key: 'ENG-142', title: 'Login page', status: 'in progress' },
      { key: 'ENG-2', title: 'Grow 100% faster', status: 'to do' },
      { key: 'ENG-3', title: 'snake_case names', status: 'Done' },
      { key: 'ENG-4', title: 'path a\\b', status: 'to do' },
      { key: null, title: 'Plain ticket', status: null },
      { key: 'ENG-6', title: 'Removed login', status: 'archived', removedAt: new Date() },
    ]);
    const ids = async (query: string) => (await items(owner, board.id, query)).items.map((item) => item.id);
    expect(await ids('?q=eng-1')).toEqual([eng142]);
    expect(await ids('?q=LOGIN')).toEqual([eng142]);
    expect(await ids(`?q=${encodeURIComponent('%')}`)).toEqual([percent]);
    expect(await ids('?q=_')).toEqual([underscore]);
    expect(await ids(`?q=${encodeURIComponent('\\')}`)).toEqual([backslash]);
    expect((await ids(`?status=${encodeURIComponent('to do')}`)).sort()).toEqual([percent, backslash].sort());
    expect(await ids('?status=to')).toEqual([]);
    const page = await items(owner, board.id);
    expect(page.statuses).toEqual(['Done', 'in progress', 'to do']);
    expect(page.items.map((item) => item.id)).not.toContain(removed);
    expect(page.items.map((item) => item.id)).toContain(plain);
    const withRemoved = await items(owner, board.id, '?includeRemoved=true&q=login');
    expect(withRemoved.items.map((item) => [item.id, item.removed])).toEqual(expect.arrayContaining([[removed, true], [eng142, false]]));
  });

  it('restricts to the given ids (the Select step’s re-check, UX §18) and maps every field', async () => {
    const owner = await signUp(app);
    const { board } = await connectedBoard(owner);
    const [a, b] = await seedItems(owner.organizationId, board.id, [
      { assignee: 'jdoe', labels: ['web', 'p1'], descriptionTruncated: true, detailsFetchedAt: null },
      { removedAt: new Date(), detailsFailed: true },
      {},
    ]);
    const page = await items(owner, board.id, `?ids=${a},${b}&includeRemoved=true`);
    const byId = new Map(page.items.map((item): [string, ExternalItem] => [item.id, item]));
    expect(byId.size).toBe(2);
    expect(byId.get(a!)).toMatchObject({ assignee: 'jdoe', labels: ['web', 'p1'], descriptionTruncated: true, detailsFetched: false, detailsFailed: false, removed: false });
    expect(byId.get(b!)).toMatchObject({ removed: true, detailsFetched: true, detailsFailed: true });
    expect((await items(owner, board.id, `?ids=${a}&ids=${b}`)).items.map((item) => item.id)).toEqual([a]);
    expect((await inject(owner, 'GET', `/api/v1/external-boards/${board.id}/items?ids=nope`)).statusCode).toBe(400);
  });

  it('F3: clips descriptions to 300 characters in the list (truncated then true); the stored text stays whole', async () => {
    const owner = await signUp(app);
    const { board } = await connectedBoard(owner);
    const long = `${'é'.repeat(299)}😀${'x'.repeat(19_000)}`;
    const [clipped, exact, short] = await seedItems(owner.organizationId, board.id, [{ description: long }, { description: 'y'.repeat(300) }, { description: 'short' }]);
    const response = await inject(owner, 'GET', `/api/v1/external-boards/${board.id}/items?ids=${clipped},${exact},${short}`);
    expect(response.body.length).toBeLessThan(5_000);
    const byId = new Map(externalItemListResponseSchema.parse(response.json()).items.map((item): [string, ExternalItem] => [item.id, item]));
    expect(byId.get(clipped!)).toMatchObject({ description: `${'é'.repeat(299)}😀`, descriptionTruncated: true });
    expect(byId.get(exact!)).toMatchObject({ description: 'y'.repeat(300), descriptionTruncated: false });
    expect(byId.get(short!)).toMatchObject({ description: 'short', descriptionTruncated: false });
    expect((await testPrisma.externalItem.findUniqueOrThrow({ where: { id: clipped! } })).description).toBe(long);
  });

  it('never queues anything from a read, and hides other organizations’ boards (C-29, AC-25)', async () => {
    const owner = await signUp(app);
    const { connection, board } = await connectedBoard(owner);
    await testPrisma.externalBoard.update({ where: { id: board.id }, data: { lastSyncedAt: new Date(Date.now() - 60 * 60_000) } });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    await items(viewer, board.id);
    await items(owner, board.id);
    expect((await integrationJobs(connection.id)).filter((job) => job.status !== 'done')).toHaveLength(0);
    const outsider = await signUp(app, { organizationName: 'Other' });
    expect((await inject(outsider, 'GET', `/api/v1/external-boards/${board.id}/items`)).statusCode).toBe(404);
  });
});

describe('item details requests (Amendment 2)', () => {
  it('asks the worker for the selected items whose details are missing, once', async () => {
    const owner = await signUp(app);
    const { connection, board } = await connectedBoard(owner);
    const [fetched, missing1, missing2] = await seedItems(owner.organizationId, board.id, [{}, { detailsFetchedAt: null }, { detailsFetchedAt: null }]);
    const url = `/api/v1/external-boards/${board.id}/details`;
    const first = await inject(owner, 'POST', url, { itemIds: [fetched, missing2, missing1] });
    expect(first.statusCode).toBe(202);
    expect(enqueueResponseSchema.parse(first.json())).toEqual({ enqueued: true });
    const request = await testPrisma.externalItemDetailRequest.findFirstOrThrow({ where: { boardId: board.id } });
    expect(request).toMatchObject({ itemIds: [missing2, missing1], connectionId: connection.id, requestedById: owner.userId });
    const jobs = await integrationJobs(connection.id, 'item_details');
    expect(jobs.map((job) => job.payload)).toEqual([{ connectionId: connection.id, boardId: board.id, requestId: request.id }]);
    // The same selection again while the job is pending: nothing new.
    expect(enqueueResponseSchema.parse((await inject(owner, 'POST', url, { itemIds: [missing1] })).json())).toEqual({ enqueued: false });
    expect(enqueueResponseSchema.parse((await inject(owner, 'POST', url, { itemIds: [fetched] })).json())).toEqual({ enqueued: false });
    expect(await testPrisma.externalItemDetailRequest.count({ where: { boardId: board.id } })).toBe(1);
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: owner.organizationId, action: 'external_board.details_requested' } });
    expect(audit.metadata).toMatchObject({ boardId: board.id, itemCount: 2 });
  });

  it('answers items_not_found with the caller’s own missing ids, for removed and foreign items', async () => {
    const owner = await signUp(app);
    const { board } = await connectedBoard(owner);
    const [live, removed] = await seedItems(owner.organizationId, board.id, [{ detailsFetchedAt: null }, { removedAt: new Date() }]);
    const otherBoard = await seedBoard(owner.organizationId, (await connectedBoard(owner)).connection.id);
    const [elsewhere] = await seedItems(owner.organizationId, otherBoard.id, [{}]);
    const response = await inject(owner, 'POST', `/api/v1/external-boards/${board.id}/details`, { itemIds: [live, removed, elsewhere] });
    expect(response.statusCode).toBe(404);
    expect(errorOf(response.json())).toMatchObject({ code: 'NOT_FOUND', details: { reason: 'items_not_found', missingCount: 2, missingItemIds: [removed, elsewhere] } });
    expect(await testPrisma.externalItemDetailRequest.count({ where: { boardId: board.id } })).toBe(0);
  });

  it('refuses viewers, disabled connections and other organizations', async () => {
    const owner = await signUp(app);
    const { connection, board } = await connectedBoard(owner);
    const [item] = await seedItems(owner.organizationId, board.id, [{ detailsFetchedAt: null }]);
    const url = `/api/v1/external-boards/${board.id}/details`;
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    expect((await inject(viewer, 'POST', url, { itemIds: [item] })).statusCode).toBe(403);
    const outsider = await signUp(app, { organizationName: 'Other' });
    expect((await inject(outsider, 'POST', url, { itemIds: [item] })).statusCode).toBe(404);
    expect((await inject(owner, 'POST', url, { itemIds: [] })).statusCode).toBe(400);
    await testPrisma.mcpConnection.update({ where: { id: connection.id }, data: { status: 'disabled' } });
    expect((await inject(owner, 'POST', url, { itemIds: [item] })).statusCode).toBe(409);
  });
});
