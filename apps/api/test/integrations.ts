import { decryptSecret, mcpConnectionAad } from '@aico/credentials';
import { testCredentialKeys } from '@aico/credentials/testing';
import type { FastifyInstance } from 'fastify';
import type { Prisma } from '@aico/database';
import { BOARD_PROVIDER_REQUIRED_TOOLS, INTEGRATIONS_QUEUE, mcpConnectionDetailSchema, type McpConnectionDetail } from '@aico/shared';
import { authed, type TestSession, testPrisma } from './helpers.ts';

/** ADR 0019 test fixtures: connections through the API, snapshots written directly (the worker's part). */

export const TEST_TOKEN = 'pk_live_TEST_TOKEN_9f3a7c2e_6789';

let counter = 0;
const uniqueName = (label: string) => `${label} ${(counter += 1)}`;

export async function addBearerConnection(
  app: FastifyInstance,
  session: TestSession,
  overrides: { name?: string; url?: string; token?: string } = {},
): Promise<McpConnectionDetail> {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/mcp-connections',
    headers: authed(session.cookie),
    payload: { name: overrides.name ?? uniqueName('ClickUp'), url: overrides.url ?? 'https://mcp.clickup.com/mcp', authType: 'bearer', token: overrides.token ?? TEST_TOKEN },
  });
  if (response.statusCode !== 201) throw new Error(`Connection creation failed (${response.statusCode}): ${response.body}`);
  return mcpConnectionDetailSchema.parse(response.json());
}

/** What the worker would leave after a successful tool sync of a ClickUp server. */
export async function markConnected(organizationId: string, connectionId: string, provider: 'clickup' | 'none' = 'clickup'): Promise<void> {
  const now = new Date();
  await testPrisma.mcpTool.createMany({
    data: [...BOARD_PROVIDER_REQUIRED_TOOLS.clickup, 'clickup_create_task'].map((name) => ({
      organizationId,
      connectionId,
      name,
      title: name,
      description: `${name}: ${'d'.repeat(600)}`,
      inputSchema: { type: 'object', properties: { list_id: { type: 'string' } } },
      readOnlyHint: name !== 'clickup_create_task',
      destructiveHint: name === 'clickup_create_task' ? false : null,
      discoveredAt: now,
    })),
    skipDuplicates: true,
  });
  await testPrisma.mcpConnection.update({
    where: { id: connectionId },
    data: { status: 'connected', statusCode: null, boardProvider: provider, serverName: 'clickup-mcp', serverVersion: '1.0.0', lastCheckedAt: now },
  });
}

export async function seedBoard(
  organizationId: string,
  connectionId: string,
  data: Partial<Prisma.ExternalBoardUncheckedCreateInput> = {},
): Promise<{ id: string; name: string }> {
  return testPrisma.externalBoard.create({
    data: { organizationId, connectionId, externalId: `list-${(counter += 1)}`, name: uniqueName('Sprint'), path: 'Space / Folder', url: 'https://app.clickup.com/l/1', itemCount: 0, syncStatus: 'ok', lastSyncedAt: new Date(), ...data },
    select: { id: true, name: true },
  });
}

export type SeedItem = Partial<Omit<Prisma.ExternalItemCreateManyInput, 'organizationId' | 'boardId'>>;

/** Items with fetched details (unless given), in the order given; returns their ids in that order. */
export async function seedItems(organizationId: string, boardId: string, items: SeedItem[]): Promise<string[]> {
  const ids: string[] = [];
  for (const item of items) {
    const n = (counter += 1);
    const row = await testPrisma.externalItem.create({
      data: {
        organizationId,
        boardId,
        externalId: `task-${n}`,
        key: `ENG-${n}`,
        title: `Ticket ${n}`,
        description: `Description ${n}`,
        status: 'to do',
        url: `https://app.clickup.com/t/${n}`,
        labels: ['web'],
        externalUpdatedAt: new Date(Date.UTC(2026, 9, 1, 0, 0, n % 60)),
        syncedAt: new Date(),
        detailsFetchedAt: new Date(),
        ...item,
      },
      select: { id: true },
    });
    ids.push(row.id);
  }
  return ids;
}

export function integrationJobs(connectionId: string, kind?: string) {
  return testPrisma.job.findMany({
    where: { queue: INTEGRATIONS_QUEUE, payload: { path: ['connectionId'], equals: connectionId }, ...(kind ? { kind: kind as never } : {}) },
    orderBy: { id: 'asc' },
  });
}

/** Opens a sealed column group of a connection with the test key (as the worker would). */
export async function openSealed(organizationId: string, connectionId: string, prefix: 'secret' | 'pending' | 'oauthCode'): Promise<string | null> {
  const row = (await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: connectionId } })) as unknown as Record<string, unknown>;
  const ciphertext = row[`${prefix}Ciphertext`] as Uint8Array | null;
  if (!ciphertext) return null;
  return decryptSecret(testCredentialKeys(), mcpConnectionAad(organizationId, connectionId, prefix), {
    ciphertext: Buffer.from(ciphertext),
    iv: Buffer.from(row[`${prefix}Iv`] as Uint8Array),
    tag: Buffer.from(row[`${prefix}Tag`] as Uint8Array),
    keyVersion: row[`${prefix}KeyVersion`] as number,
  });
}

/** The sign-in state the API sealed for the worker (tests play the browser coming back with it). */
export async function pendingState(organizationId: string, connectionId: string): Promise<string> {
  const opened = await openSealed(organizationId, connectionId, 'pending');
  if (!opened) throw new Error('No pending sign-in');
  return (JSON.parse(opened) as { state: string }).state;
}

/** What the discovery job leaves: the authorization link (contains the state). */
export async function markDiscovered(connectionId: string, state: string): Promise<void> {
  await testPrisma.mcpConnection.update({
    where: { id: connectionId },
    data: { authorizeUrl: `https://auth.example.com/authorize?client_id=c&state=${encodeURIComponent(state)}`, oauthClientId: 'registered-client' },
  });
}
