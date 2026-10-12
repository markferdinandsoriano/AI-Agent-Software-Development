import { randomUUID } from 'node:crypto';
import { type FakeMcpServer, clickupFakeTools, startFakeMcpServer } from '@aico/mcp-client/testing';
import type * as Orchestration from '@aico/orchestration';
import { IntegrationQueueError } from '@aico/orchestration';
import { afterAll, afterEach, describe, expect, it, vi } from 'vitest';
import { createBearerConnection, createOrg, testContext, testLane, testPrisma } from './test-helpers.ts';

/** What the stale-credential re-enqueue does next: pass through, or fail the way a test asks (CR-3). */
const enqueueFailure = vi.hoisted(() => ({ next: null as null | (() => Error) }));
vi.mock('@aico/orchestration', async (importOriginal) => {
  const actual = await importOriginal<typeof Orchestration>();
  return {
    ...actual,
    enqueueIntegrationJob: (...args: Parameters<typeof actual.enqueueIntegrationJob>) => {
      const fail = enqueueFailure.next;
      enqueueFailure.next = null;
      return fail ? Promise.reject(fail()) : actual.enqueueIntegrationJob(...args);
    },
  };
});

const prisma = testPrisma();
const TOKEN = 'pk_live_bearer_token_0002';
const servers: FakeMcpServer[] = [];
afterEach(async () => {
  enqueueFailure.next = null;
  for (const server of servers.splice(0)) await server.close();
});
afterAll(() => prisma.$disconnect());

const clickupData = () => ({ lists: [{ id: 'L1', name: 'Backlog', space: 'Product' }], tasks: { L1: [] } });

/** A claimed tool sync whose credential is replaced while it runs (so it ends in the stale-credential settle). */
async function staleSync(failure: (() => Error) | null) {
  const server = await startFakeMcpServer({ tools: clickupFakeTools(clickupData()), requireToken: TOKEN });
  servers.push(server);
  const org = await createOrg(prisma);
  let connectionId = '';
  let bumped = false;
  const lookup = async () => {
    if (!bumped && connectionId) {
      bumped = true;
      await prisma.mcpConnection.update({ where: { id: connectionId }, data: { credentialRevision: { increment: 1 }, status: 'connecting' } });
      // Armed only now: the connection's own first enqueue (in createBearerConnection) must go through.
      enqueueFailure.next = failure;
    }
    return [{ address: '127.0.0.1', family: 4 as const }];
  };
  const ctx = testContext(prisma, { lookup });
  const conn = await createBearerConnection(prisma, ctx, org, { url: `http://localhost:${new URL(server.url).port}/mcp`, token: TOKEN });
  connectionId = conn.id;
  const lane = testLane(ctx);
  const [claimed] = await lane.claim(1);
  return { ctx, lane, claimed: claimed!, conn };
}

describe('CR-3: the stale-credential settle', () => {
  it('an IntegrationQueueError from the re-enqueue (connection or board gone) is expected: the job ends stale', async () => {
    const { ctx, lane, claimed } = await staleSync(() => new IntegrationQueueError('MCP connection not found in this organization'));
    expect(await lane.process(claimed)).toBe('stale');
    expect(await prisma.job.findUniqueOrThrow({ where: { id: claimed.id } })).toMatchObject({ status: 'done', lastError: 'Credential changed while running' });
    expect(await prisma.job.count({ where: { queue: ctx.queue, status: 'queued' } })).toBe(0);
  });

  it('any other error propagates and rolls the settle back (the job stays leased for the reaper)', async () => {
    const { lane, claimed } = await staleSync(() => new Error('connection terminated unexpectedly'));
    await expect(lane.process(claimed)).rejects.toThrow('connection terminated unexpectedly');
    expect(await prisma.job.findUniqueOrThrow({ where: { id: claimed.id } })).toMatchObject({ status: 'leased', leaseToken: claimed.leaseToken });
  });
});

describe('CR-3: the lease heartbeat', () => {
  it('logs a warning (ids only) when the lease is no longer held', async () => {
    // Board discovery calls the hierarchy tool, which answers after 1.5 s: past the first heartbeat (1 s).
    const slowTools = clickupFakeTools(clickupData()).map((tool) =>
      tool.name === 'clickup_get_workspace_hierarchy'
        ? { ...tool, handler: (args: Record<string, unknown>) => new Promise((resolve) => setTimeout(() => resolve(tool.handler!(args)), 1_500)) }
        : tool,
    );
    const server = await startFakeMcpServer({ tools: slowTools, requireToken: TOKEN });
    servers.push(server);
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });
    await testLane(ctx).drain(1);
    const discovery = await prisma.job.findFirstOrThrow({ where: { queue: ctx.queue, kind: 'board_sync' } });
    const lane = testLane(ctx, { heartbeatMs: 1_000 });
    const [claimed] = await lane.claim(1);
    expect(claimed?.id).toBe(discovery.id);
    // Another worker reclaimed it (its lease expired meanwhile): the token this worker holds no longer matches.
    await prisma.job.update({ where: { id: claimed!.id }, data: { leaseToken: randomUUID() } });
    expect(await lane.process(claimed!)).toBe('lost');
    const warnings = ctx.lines.map((line) => JSON.parse(line) as Record<string, unknown>).filter((line) => line.msg === 'Integration job lease lost');
    expect(warnings.length).toBeGreaterThanOrEqual(1);
    expect(warnings[0]).toMatchObject({ jobId: claimed!.id, organizationId: org.organizationId, kind: 'board_sync' });
    expect(ctx.lines.join('\n')).not.toContain(TOKEN);
  });
});
