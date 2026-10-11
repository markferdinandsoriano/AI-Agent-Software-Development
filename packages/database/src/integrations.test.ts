import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNotificationListener, createPrismaClient, type NotificationListener } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

/** ADR 0019 schema: MCP connections, tools, external boards and items, detail requests, imports; triggers and constraints. */
const prisma = createPrismaClient(TEST_DATABASE_URL);
let listener: NotificationListener;
const received: Record<string, unknown>[] = [];
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');

beforeAll(async () => {
  listener = createNotificationListener(TEST_DATABASE_URL, { minBackoffMs: 50, maxBackoffMs: 200 });
  listener.on('notification', (payload) => received.push(JSON.parse(payload) as Record<string, unknown>));
  const listening = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('LISTEN was not established within 15 s')), 15_000);
    listener.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await listener.start();
  await listening;
});
afterAll(async () => {
  await listener.close();
  await prisma.$disconnect();
});

async function waitFor<T>(read: () => T | undefined, timeoutMs = 15_000): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function org() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'U', passwordHash: 'x' } });
  return { organization, user };
}

async function connection(ctx: { organization: { id: string }; user: { id: string } }, overrides: Record<string, unknown> = {}) {
  return prisma.mcpConnection.create({
    data: {
      organizationId: ctx.organization.id,
      name: `Server ${randomUUID()}`,
      url: 'https://mcp.example.com/mcp?tenant=secret-tenant',
      authType: 'bearer',
      createdById: ctx.user.id,
      ...overrides,
    },
  });
}

async function board(ctx: { organization: { id: string } }, connectionId: string, externalId = randomUUID()) {
  return prisma.externalBoard.create({ data: { organizationId: ctx.organization.id, connectionId, externalId, name: 'Sprint board' } });
}

async function item(ctx: { organization: { id: string } }, boardId: string, externalId = randomUUID()) {
  return prisma.externalItem.create({
    data: { organizationId: ctx.organization.id, boardId, externalId, title: 'Secret ticket title', syncedAt: new Date() },
  });
}

const eventsOf = (type: string, key: string, id: string) => received.filter((event) => event.type === type && event[key] === id);

describe('live events (ADR 0008, C-19)', () => {
  it('announces a connection insert, status, sign-in link, provider and check changes with ids and status only', async () => {
    const ctx = await org();
    const row = await connection(ctx);
    const first = await waitFor(() => eventsOf('mcp_connection.status', 'connectionId', row.id)[0]);
    expect(first).toEqual({ v: 1, organizationId: ctx.organization.id, type: 'mcp_connection.status', connectionId: row.id, status: 'connecting', at: expect.any(String) });

    await prisma.mcpConnection.update({ where: { id: row.id }, data: { status: 'connected' } });
    expect(await waitFor(() => eventsOf('mcp_connection.status', 'connectionId', row.id).find((e) => e.status === 'connected'))).toBeDefined();

    for (const data of [
      { authorizeUrl: 'https://auth.example.com/authorize?state=abc' },
      { boardProvider: 'clickup' as const },
      { lastCheckedAt: new Date() },
    ]) {
      const before = eventsOf('mcp_connection.status', 'connectionId', row.id).length;
      await prisma.mcpConnection.update({ where: { id: row.id }, data });
      expect(await waitFor(() => (eventsOf('mcp_connection.status', 'connectionId', row.id).length > before ? true : undefined)), JSON.stringify(data)).toBe(true);
    }
    for (const event of eventsOf('mcp_connection.status', 'connectionId', row.id)) {
      expect(Object.keys(event).sort()).toEqual(['at', 'connectionId', 'organizationId', 'status', 'type', 'v']);
      expect(JSON.stringify(event)).not.toMatch(/secret-tenant|state=abc|Server /);
    }
  });

  it('stays silent on a rename, a token replacement or a status detail change, and announces a delete', async () => {
    const ctx = await org();
    const row = await connection(ctx);
    await waitFor(() => eventsOf('mcp_connection.status', 'connectionId', row.id)[0]);
    await prisma.mcpConnection.update({ where: { id: row.id }, data: { name: 'Renamed' } });
    await prisma.mcpConnection.update({
      where: { id: row.id },
      data: { secretCiphertext: Buffer.from('c'), secretIv: Buffer.alloc(12), secretTag: Buffer.alloc(16), secretKeyVersion: 1, credentialRevision: 1 },
    });
    // A marker event on another row: anything the two updates above emitted would have arrived before it.
    const marker = await connection(ctx);
    await waitFor(() => eventsOf('mcp_connection.status', 'connectionId', marker.id)[0]);
    expect(eventsOf('mcp_connection.status', 'connectionId', row.id)).toHaveLength(1);

    await prisma.mcpConnection.delete({ where: { id: row.id } });
    expect(await waitFor(() => eventsOf('mcp_connection.status', 'connectionId', row.id).find((e) => e.status === 'deleted'))).toMatchObject({
      organizationId: ctx.organization.id,
    });
  });

  it('announces a board insert, sync status, last sync and details changes, but not an item count change', async () => {
    const ctx = await org();
    const conn = await connection(ctx);
    const row = await board(ctx, conn.id);
    const first = await waitFor(() => eventsOf('external_board.status', 'boardId', row.id)[0]);
    expect(first).toEqual({
      v: 1, organizationId: ctx.organization.id, type: 'external_board.status', connectionId: conn.id, boardId: row.id, status: 'never', at: expect.any(String),
    });
    await prisma.externalBoard.update({ where: { id: row.id }, data: { syncStatus: 'syncing' } });
    await prisma.externalBoard.update({ where: { id: row.id }, data: { itemCount: 12 } });
    await prisma.externalBoard.update({ where: { id: row.id }, data: { syncStatus: 'ok', lastSyncedAt: new Date() } });
    await prisma.externalBoard.update({ where: { id: row.id }, data: { lastSyncedAt: new Date(Date.now() + 1000) } });
    await prisma.externalBoard.update({ where: { id: row.id }, data: { detailsFetchedAt: new Date() } });
    const statuses = await waitFor(() => {
      const events = eventsOf('external_board.status', 'boardId', row.id);
      return events.length >= 5 ? events.map((e) => e.status) : undefined;
    });
    expect(statuses).toEqual(['never', 'syncing', 'ok', 'ok', 'ok']);
    for (const event of eventsOf('external_board.status', 'boardId', row.id)) expect(JSON.stringify(event)).not.toContain('Sprint board');
    await prisma.externalBoard.delete({ where: { id: row.id } });
    expect(await waitFor(() => eventsOf('external_board.status', 'boardId', row.id).find((e) => e.status === 'deleted'))).toMatchObject({ connectionId: conn.id });
  });

  it('never announces item writes (the board row carries them)', async () => {
    const ctx = await org();
    const conn = await connection(ctx);
    const row = await board(ctx, conn.id);
    await item(ctx, row.id);
    const marker = await connection(ctx);
    await waitFor(() => eventsOf('mcp_connection.status', 'connectionId', marker.id)[0]);
    expect(received.filter((event) => JSON.stringify(event).includes('Secret ticket title'))).toEqual([]);
    expect(received.filter((event) => typeof event.type === 'string' && event.type.startsWith('external_item'))).toEqual([]);
  });
});

describe('constraints', () => {
  it('keeps names unique per organization', async () => {
    const ctx = await org();
    await connection(ctx, { name: 'Same' });
    await expect(connection(ctx, { name: 'Same' })).rejects.toThrow();
    await expect(connection(await org(), { name: 'Same' })).resolves.toBeDefined();
  });

  it('refuses a child row whose organization differs from its parent (composite foreign keys)', async () => {
    const a = await org();
    const b = await org();
    const conn = await connection(a);
    const boardA = await board(a, conn.id);
    await expect(
      prisma.mcpTool.create({ data: { organizationId: b.organization.id, connectionId: conn.id, name: 't', inputSchema: {}, discoveredAt: new Date() } }),
    ).rejects.toThrow();
    await expect(prisma.externalBoard.create({ data: { organizationId: b.organization.id, connectionId: conn.id, externalId: 'x', name: 'n' } })).rejects.toThrow();
    await expect(item(b, boardA.id)).rejects.toThrow();
    await expect(
      prisma.externalItemDetailRequest.create({
        data: { organizationId: b.organization.id, connectionId: conn.id, boardId: boardA.id, itemIds: [randomUUID()], requestedById: b.user.id },
      }),
    ).rejects.toThrow();
  });

  it('stores a sealed secret all or nothing, for the secret, the pending sign-in and the OAuth code', async () => {
    const ctx = await org();
    for (const prefix of ['secret', 'pending', 'oauthCode']) {
      await expect(connection(ctx, { [`${prefix}Ciphertext`]: Buffer.from('c') }), prefix).rejects.toThrow();
      await expect(
        connection(ctx, { [`${prefix}Ciphertext`]: Buffer.from('c'), [`${prefix}Iv`]: Buffer.alloc(12), [`${prefix}Tag`]: Buffer.alloc(16), [`${prefix}KeyVersion`]: 1 }),
        prefix,
      ).resolves.toBeDefined();
    }
  });

  it('accepts only the known status codes and https authorize URLs', async () => {
    const ctx = await org();
    await expect(connection(ctx, { status: 'error', statusCode: 'auth_rejected' })).resolves.toBeDefined();
    await expect(connection(ctx, { status: 'error', statusCode: 'Bearer abc leaked' })).rejects.toThrow();
    await expect(connection(ctx, { authorizeUrl: 'javascript:alert(1)' })).rejects.toThrow();
  });

  it('bounds a detail request to 1–50 items', async () => {
    const ctx = await org();
    const conn = await connection(ctx);
    const row = await board(ctx, conn.id);
    const request = (itemIds: string[]) =>
      prisma.externalItemDetailRequest.create({ data: { organizationId: ctx.organization.id, connectionId: conn.id, boardId: row.id, itemIds, requestedById: ctx.user.id } });
    await expect(request([])).rejects.toThrow();
    await expect(request(Array.from({ length: 51 }, randomUUID))).rejects.toThrow();
    await expect(request(Array.from({ length: 50 }, randomUUID))).resolves.toBeDefined();
  });

  it('keeps the import idempotency key unique per organization and item positions unique per import', async () => {
    const ctx = await org();
    const project = await prisma.project.create({ data: { organizationId: ctx.organization.id, name: 'P', brief: 'B', createdById: ctx.user.id } });
    const key = randomUUID();
    const data = { organizationId: ctx.organization.id, provider: 'clickup' as const, connectionName: 'c', boardName: 'b', boardExternalId: 'x', importedById: ctx.user.id, idempotencyKey: key, requestHash: 'h' };
    const imported = await prisma.projectImport.create({ data: { ...data, projectId: project.id } });
    const other = await prisma.project.create({ data: { organizationId: ctx.organization.id, name: 'P2', brief: 'B', createdById: ctx.user.id } });
    await expect(prisma.projectImport.create({ data: { ...data, projectId: other.id } })).rejects.toThrow();
    await prisma.projectImportItem.create({ data: { organizationId: ctx.organization.id, importId: imported.id, position: 1, title: 't' } });
    await expect(prisma.projectImportItem.create({ data: { organizationId: ctx.organization.id, importId: imported.id, position: 1, title: 't' } })).rejects.toThrow();
    await expect(prisma.projectImportItem.create({ data: { organizationId: ctx.organization.id, importId: imported.id, position: 0, title: 't' } })).rejects.toThrow();
  });

  it('deleting a connection removes its tools, boards, items and detail requests, and keeps import provenance', async () => {
    const ctx = await org();
    const conn = await connection(ctx);
    await prisma.mcpTool.create({ data: { organizationId: ctx.organization.id, connectionId: conn.id, name: 't', inputSchema: {}, discoveredAt: new Date() } });
    const row = await board(ctx, conn.id);
    const ticket = await item(ctx, row.id);
    await prisma.externalItemDetailRequest.create({ data: { organizationId: ctx.organization.id, connectionId: conn.id, boardId: row.id, itemIds: [ticket.id], requestedById: ctx.user.id } });
    const project = await prisma.project.create({ data: { organizationId: ctx.organization.id, name: 'P', brief: 'B', createdById: ctx.user.id } });
    const imported = await prisma.projectImport.create({
      data: {
        organizationId: ctx.organization.id, projectId: project.id, connectionId: conn.id, provider: 'clickup', connectionName: 'c', boardName: 'b',
        boardExternalId: row.externalId, importedById: ctx.user.id, idempotencyKey: randomUUID(), requestHash: 'h',
      },
    });
    await prisma.projectImportItem.create({
      data: { organizationId: ctx.organization.id, importId: imported.id, position: 1, externalItemId: ticket.id, key: 'CU-1', title: 'T', url: null },
    });

    await prisma.mcpConnection.delete({ where: { id: conn.id } });
    expect(await prisma.mcpTool.count({ where: { connectionId: conn.id } })).toBe(0);
    expect(await prisma.externalBoard.count({ where: { connectionId: conn.id } })).toBe(0);
    expect(await prisma.externalItem.count({ where: { boardId: row.id } })).toBe(0);
    expect(await prisma.externalItemDetailRequest.count({ where: { connectionId: conn.id } })).toBe(0);
    const kept = await prisma.projectImport.findUniqueOrThrow({ where: { id: imported.id }, include: { items: true } });
    expect(kept.connectionId).toBeNull();
    expect(kept.items).toEqual([expect.objectContaining({ externalItemId: null, key: 'CU-1', title: 'T', position: 1 })]);
  });

  it('accepts the integration job kinds', async () => {
    const ctx = await org();
    for (const kind of ['mcp_oauth_discover', 'mcp_oauth_exchange', 'mcp_sync_tools', 'board_sync', 'item_details'] as const)
      await prisma.job.create({ data: { organizationId: ctx.organization.id, queue: 'integrations-test', kind, payload: {}, idempotencyKey: `${kind}:${randomUUID()}`, status: 'done' } });
  });
});

describe('migrations (C-26)', () => {
  const dirs = readdirSync(migrationsDir).filter((name) => /^\d{14}_/.test(name)).sort();
  const mcp = dirs.filter((name) => name.includes('mcp'));

  it('puts the enum values in their own migration, both after the GitHub connection migration', () => {
    expect(mcp).toHaveLength(2);
    for (const name of mcp) expect(name > '20261011230000').toBe(true);
    const enums = readFileSync(path.join(migrationsDir, mcp[0]!, 'migration.sql'), 'utf8');
    expect(mcp[0]).toMatch(/enum_values$/);
    const statements = enums.split(';').map((s) => s.replace(/--.*$/gm, '').trim()).filter(Boolean);
    for (const statement of statements) expect(statement).toMatch(/^(CREATE TYPE|ALTER TYPE)/);
    expect(enums).toContain(`ALTER TYPE "JobKind" ADD VALUE 'item_details'`);
  });
});
