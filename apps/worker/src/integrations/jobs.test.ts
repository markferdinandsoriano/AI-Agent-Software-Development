import { createHash } from 'node:crypto';
import { createServer, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { type FakeMcpServer, clickupFakeTools, startFakeMcpServer } from '@aico/mcp-client/testing';
import { afterAll, afterEach, describe, expect, it } from 'vitest';
import { freshAccessToken, openConnectionSecret, seal, sealedColumns, withConnectionSession } from './secrets.ts';
import {
  createBearerConnection,
  createOAuthConnection,
  createOrg,
  enqueue,
  fixedLookup,
  keys,
  simulateCallback,
  testContext,
  testLane,
  testPrisma,
} from './test-helpers.ts';

const prisma = testPrisma();
const TOKEN = 'pk_live_bearer_token_0001';
const servers: FakeMcpServer[] = [];
async function fake(options: Parameters<typeof startFakeMcpServer>[0]) {
  const server = await startFakeMcpServer(options);
  servers.push(server);
  return server;
}
afterEach(async () => {
  for (const server of servers.splice(0)) await server.close();
});
afterAll(() => prisma.$disconnect());
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Signs an OAuth connection in through the lane, then stores its access token as expiring in 10 s (inside the margin). */
async function signedInNearExpiry(ctx: ReturnType<typeof testContext>, server: FakeMcpServer) {
  const org = await createOrg(prisma);
  const conn = await createOAuthConnection(prisma, ctx, org, { url: server.url });
  const lane = testLane(ctx);
  await lane.drain();
  const { code } = server.oauth!.approve((await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).authorizeUrl!);
  await simulateCallback(prisma, ctx, conn, code);
  await lane.drain();
  const signedIn = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
  const current = openConnectionSecret(keys, signedIn);
  if (current?.kind !== 'oauth') throw new Error('expected an OAuth secret');
  const before = { ...current.secret, expiresAt: new Date(Date.now() + 10_000).toISOString() };
  await prisma.mcpConnection.update({ where: { id: conn.id }, data: sealedColumns('secret', seal(keys, signedIn, 'secret', JSON.stringify(before))) });
  return { conn, before, row: await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } }) };
}

async function storedOAuthSecret(connectionId: string) {
  const opened = openConnectionSecret(keys, await prisma.mcpConnection.findUniqueOrThrow({ where: { id: connectionId } }));
  if (opened?.kind !== 'oauth') throw new Error('expected an OAuth secret');
  return opened.secret;
}

/** An HTTP server that accepts requests and never answers them (closes them on close()). */
async function startHangingServer(): Promise<{ url: string; close: () => Promise<void> }> {
  const open = new Set<ServerResponse>();
  const server = createServer((_req, res) => {
    open.add(res);
    res.once('close', () => open.delete(res));
  });
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const { port } = server.address() as AddressInfo;
  return {
    url: `http://127.0.0.1:${port}/mcp`,
    close: async () => {
      for (const res of open) res.destroy();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
  };
}

const clickupData = () => ({
  lists: [
    { id: 'L1', name: 'Backlog', space: 'Product', folder: 'Engineering' },
    { id: 'L2', name: 'Ideas', space: 'Marketing' },
  ],
  tasks: { L1: [{ id: 't1', name: 'One' }], L2: [] },
});

describe('mcp_sync_tools', () => {
  it('connects a bearer server: tools with hints, server name, ClickUp detected, boards discovered (AC-10)', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), requireToken: TOKEN, serverName: 'fake-clickup' });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });

    expect(await testLane(ctx).drain()).toBe(2);
    const row = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    expect(row).toMatchObject({ status: 'connected', statusCode: null, serverName: 'fake-clickup', serverVersion: '1.2.3', boardProvider: 'clickup', toolsTruncated: false });
    expect(row.lastCheckedAt).not.toBeNull();
    const tools = await prisma.mcpTool.findMany({ where: { connectionId: conn.id }, orderBy: { name: 'asc' } });
    expect(tools.map((tool) => [tool.name, tool.readOnlyHint, tool.destructiveHint])).toEqual([
      ['clickup_create_task', false, false],
      ['clickup_filter_tasks', true, null],
      ['clickup_get_task', true, null],
      ['clickup_get_workspace_hierarchy', true, null],
    ]);
    expect(tools.every((tool) => tool.organizationId === org.organizationId)).toBe(true);
    const jobs = await prisma.job.findMany({ where: { queue: ctx.queue }, orderBy: { createdAt: 'asc' } });
    expect(jobs.map((job) => [job.kind, job.status])).toEqual([
      ['mcp_sync_tools', 'done'],
      ['board_sync', 'done'],
    ]);
    expect(jobs[1]?.payload).toEqual({ connectionId: conn.id, boardId: null });
    const boards = await prisma.externalBoard.findMany({ where: { connectionId: conn.id }, orderBy: { name: 'asc' } });
    expect(boards.map((board) => [board.externalId, board.name, board.path, board.syncStatus])).toEqual([
      ['L1', 'Backlog', 'Product / Engineering', 'never'],
      ['L2', 'Ideas', 'Marketing', 'never'],
    ]);
  });

  it('keeps an admin-set provider (AC-11) and lists an unknown server as Tools only (AC-29)', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), requireToken: TOKEN });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const pinned = await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN, boardProvider: 'none', setByAdmin: true });
    const other = await fake({ tools: [{ name: 'echo', handler: (args) => args }], requireToken: TOKEN });
    const plain = await createBearerConnection(prisma, ctx, org, { url: other.url, token: TOKEN });
    await testLane(ctx).drain();
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: pinned.id } })).toMatchObject({ status: 'connected', boardProvider: 'none' });
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: plain.id } })).toMatchObject({ status: 'connected', boardProvider: 'none' });
    expect(await prisma.job.count({ where: { queue: ctx.queue, kind: 'board_sync' } })).toBe(0);
  });

  it('a wrong token is error/auth_rejected and the job is dead after one attempt (AC-12)', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), requireToken: TOKEN });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: server.url, token: 'pk_wrong_token_9999' });
    await testLane(ctx).drain();
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'auth_rejected' });
    expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'dead', attempts: 1, lastError: 'mcp_sync_tools: auth_rejected' });
  });

  it('never contacts a disabled connection; its job ends done (AC-16)', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), requireToken: TOKEN });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });
    await prisma.mcpConnection.update({ where: { id: conn.id }, data: { status: 'disabled' } });
    await testLane(ctx).drain();
    expect(server.requests).toHaveLength(0);
    expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'done' });
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'disabled' });
  });

  it('Review Focus 1: a public name resolving to a private address is error/blocked_address and nothing is sent', async () => {
    const lookup = fixedLookup('10.0.0.5');
    const ctx = testContext(prisma, { lookup, allowLoopback: false });
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: 'https://blocked.test/mcp', token: TOKEN });
    await testLane(ctx).drain();
    expect(lookup.names).toEqual(['blocked.test']);
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'blocked_address' });
    expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'dead', attempts: 1 });

    const mapped = testContext(prisma, { lookup: fixedLookup('::ffff:127.0.0.1', 6), allowLoopback: false });
    const conn2 = await createBearerConnection(prisma, mapped, org, { url: 'https://mapped.test/mcp', token: TOKEN });
    await testLane(mapped).drain();
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn2.id } })).toMatchObject({ status: 'error', statusCode: 'blocked_address' });
  });

  it('an unreachable server is retried with backoff, then error/unreachable on the last attempt', async () => {
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: 'http://127.0.0.1:1/mcp', token: TOKEN });
    const lane = testLane(ctx);
    await lane.drain();
    expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'queued', attempts: 1, lastError: 'mcp_sync_tools: unreachable' });
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'connecting' });
    for (let attempt = 2; attempt <= 3; attempt++) {
      await prisma.job.update({ where: { id: conn.jobId }, data: { runAfter: new Date(Date.now() - 1000) } });
      await lane.drain();
    }
    expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'dead', attempts: 3 });
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'unreachable' });
  });

  it('a result read under a replaced token is discarded and the job queues itself again (A-11, AC-51)', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), requireToken: TOKEN });
    const port = new URL(server.url).port;
    const org = await createOrg(prisma);
    let connectionId = '';
    let bumped = false;
    // The lookup runs after the job read the connection and before it writes: the API replaces the token there.
    const lookup = async (host: string) => {
      if (!bumped && connectionId) {
        bumped = true;
        await prisma.mcpConnection.update({ where: { id: connectionId }, data: { credentialRevision: { increment: 1 }, status: 'connecting' } });
      }
      void host;
      return [{ address: '127.0.0.1', family: 4 as const }];
    };
    const ctx = testContext(prisma, { lookup });
    const conn = await createBearerConnection(prisma, ctx, org, { url: `http://localhost:${port}/mcp`, token: TOKEN });
    connectionId = conn.id;
    const lane = testLane(ctx);
    const [claimed] = await lane.claim(1);
    expect(await lane.process(claimed!)).toBe('stale');
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'connecting', serverName: null });
    expect(await prisma.mcpTool.count({ where: { connectionId: conn.id } })).toBe(0);
    const again = await prisma.job.findMany({ where: { queue: ctx.queue, kind: 'mcp_sync_tools', status: 'queued' } });
    expect(again).toHaveLength(1);
    await lane.drain();
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'connected' });
  });
});

describe('OAuth sign-in jobs', () => {
  it('discovery stores the sign-in link; the exchange stores tokens, erases the pending sign-in, audits and syncs tools', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), oauth: {} });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createOAuthConnection(prisma, ctx, org, { url: server.url });
    const lane = testLane(ctx);
    await lane.drain();

    const pending = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    expect(pending.status).toBe('pending_auth');
    expect(pending.authorizeUrl).not.toBeNull();
    const link = new URL(pending.authorizeUrl!);
    expect(link.origin).toBe(server.origin);
    expect(link.searchParams.get('state')).toBe(conn.state);
    expect(link.searchParams.get('redirect_uri')).toBe('http://localhost:3100/mcp/oauth/callback');
    expect(link.searchParams.get('code_challenge_method')).toBe('S256');
    expect(pending.oauthClientId).toMatch(/^client-/);
    expect(server.oauth!.stats.registrations).toBe(1);

    const { code } = server.oauth!.approve(pending.authorizeUrl!);
    await simulateCallback(prisma, ctx, conn, code);
    await lane.drain();

    const row = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    expect(row).toMatchObject({ status: 'connected', boardProvider: 'clickup', secretLast4: null, pendingCiphertext: null, oauthCodeCiphertext: null, oauthStateHash: null, authorizeUrl: null });
    expect(row.credentialRevision).toBe(pending.credentialRevision + 1);
    const secret = openConnectionSecret(keys, row);
    expect(secret?.kind).toBe('oauth');
    expect(server.oauth!.acceptsAccessToken(secret?.kind === 'oauth' ? secret.secret.accessToken : '')).toBe(true);
    const audit = await prisma.auditLog.findMany({ where: { organizationId: org.organizationId, action: 'mcp_connection.authorized' } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({ actorUserId: org.userId, targetId: conn.id, targetType: 'mcp_connection' });
    expect((await prisma.job.findMany({ where: { queue: ctx.queue } })).map((job) => [job.kind, job.status]).sort()).toEqual([
      ['board_sync', 'done'],
      ['mcp_oauth_discover', 'done'],
      ['mcp_oauth_exchange', 'done'],
      ['mcp_sync_tools', 'done'],
    ]);

    // AC-43: no secret on any surface the worker writes.
    const secrets = [code, conn.state, secret?.kind === 'oauth' ? secret.secret.accessToken : 'x', secret?.kind === 'oauth' ? (secret.secret.refreshToken ?? 'x') : 'x'];
    const surfaces = JSON.stringify([await prisma.job.findMany({ where: { queue: ctx.queue }, select: { payload: true, lastError: true } }), audit.map((entry) => entry.metadata), ctx.lines]);
    for (const value of secrets) expect(surfaces).not.toContain(value);
  });

  it('a pre-registered client keeps its secret through the exchange; a refused exchange is error/auth_rejected', async () => {
    const server = await fake({ tools: [], oauth: { clients: [{ clientId: 'preset', clientSecret: 'preset-secret-value' }] } });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createOAuthConnection(prisma, ctx, org, { url: server.url, clientId: 'preset', clientSecret: 'preset-secret-value' });
    const lane = testLane(ctx);
    await lane.drain();
    const pending = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    expect(server.oauth!.stats.registrations).toBe(0);
    const { code } = server.oauth!.approve(pending.authorizeUrl!);
    await simulateCallback(prisma, ctx, conn, code);
    await lane.drain();
    const row = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    expect(row.status).toBe('connected');
    const secret = openConnectionSecret(keys, row);
    expect(secret?.kind === 'oauth' ? secret.secret.clientSecret : null).toBe('preset-secret-value');

    // A second sign-in whose code was already used: the exchange is refused.
    const again = await createOAuthConnection(prisma, ctx, org, { url: server.url, clientId: 'preset', clientSecret: 'preset-secret-value' });
    await lane.drain();
    await simulateCallback(prisma, ctx, again, code);
    await lane.drain();
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: again.id } })).toMatchObject({
      status: 'error',
      statusCode: 'auth_rejected',
      pendingCiphertext: null,
      oauthCodeCiphertext: null,
      authorizeUrl: null,
    });
  });

  it('discovery that finds no OAuth metadata is error/protocol_error and clears the pending sign-in', async () => {
    const server = await fake({ tools: [] });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createOAuthConnection(prisma, ctx, org, { url: server.url });
    await testLane(ctx).drain();
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'protocol_error', oauthStateHash: null, pendingCiphertext: null });
  });

  it('Review Focus 5: an access token expiring while two jobs use it is refreshed exactly once, and both succeed', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), oauth: {} });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createOAuthConnection(prisma, ctx, org, { url: server.url });
    const lane = testLane(ctx);
    await lane.drain();
    const { code } = server.oauth!.approve((await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).authorizeUrl!);
    await simulateCallback(prisma, ctx, conn, code);
    await lane.drain();
    expect(server.oauth!.stats.refreshes).toBe(0);
    // The stored access token now expires in 10 s (inside the 60 s refresh margin).
    const signedIn = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    const current = openConnectionSecret(keys, signedIn);
    if (current?.kind !== 'oauth') throw new Error('expected an OAuth secret');
    const nearExpiry = { ...current.secret, expiresAt: new Date(Date.now() + 10_000).toISOString() };
    await prisma.mcpConnection.update({ where: { id: conn.id }, data: sealedColumns('secret', seal(keys, signedIn, 'secret', JSON.stringify(nearExpiry))) });

    const row = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    const results = await Promise.all([
      withConnectionSession(ctx, row, async (session) => (await session.listTools()).tools.length),
      withConnectionSession(ctx, row, async (session) => (await session.listTools()).tools.length),
    ]);
    expect(results).toEqual([4, 4]);
    expect(server.oauth!.stats.refreshes).toBe(1);
    const after = openConnectionSecret(keys, await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } }));
    expect(after?.kind === 'oauth' && Date.parse(after.secret.expiresAt!) > Date.now()).toBe(true);
  });

  it('F1: a slow token refresh never holds the connection row, so an API mutation meanwhile commits in time', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), oauth: {} });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createOAuthConnection(prisma, ctx, org, { url: server.url });
    const lane = testLane(ctx);
    await lane.drain();
    const { code } = server.oauth!.approve((await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).authorizeUrl!);
    await simulateCallback(prisma, ctx, conn, code);
    await lane.drain();
    const signedIn = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    const current = openConnectionSecret(keys, signedIn);
    if (current?.kind !== 'oauth') throw new Error('expected an OAuth secret');
    const nearExpiry = { ...current.secret, expiresAt: new Date(Date.now() + 10_000).toISOString() };
    await prisma.mcpConnection.update({ where: { id: conn.id }, data: sealedColumns('secret', seal(keys, signedIn, 'secret', JSON.stringify(nearExpiry))) });
    // The authorization server takes 6 s to answer: longer than an API transaction's 5 s default.
    server.oauth!.setTokenDelay(6_000);

    const row = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    const job = withConnectionSession(ctx, row, async (session) => (await session.listTools()).tools.length);
    await new Promise((resolve) => setTimeout(resolve, 500));
    // What PATCH /mcp-connections/:id and POST /external-boards/:id/sync do: lockMcpConnection's exact SQL (FOR NO KEY
    // UPDATE on the row) and a write, in a transaction with Prisma's default options, as the API runs them.
    const started = Date.now();
    await prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<{ id: string }[]>`
        SELECT id FROM "McpConnection" WHERE id = ${conn.id}::uuid AND "organizationId" = ${org.organizationId}::uuid FOR NO KEY UPDATE`;
      expect(locked).toHaveLength(1);
      await tx.mcpConnection.update({ where: { id: conn.id }, data: { name: `Renamed ${conn.id.slice(0, 8)}` } });
    });
    expect(Date.now() - started).toBeLessThan(1_000);
    // The refresh still completes once (the rename is not a credential change) and the job uses the new token.
    expect(await job).toBe(4);
    expect(server.oauth!.stats.refreshes).toBe(1);
    const after = await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } });
    expect(after.name).toBe(`Renamed ${conn.id.slice(0, 8)}`);
    const opened = openConnectionSecret(keys, after);
    expect(opened?.kind === 'oauth' && opened.secret.accessToken !== current.secret.accessToken).toBe(true);
  }, 20_000);

  it('fix pass 2: a rotated refresh token is stored even when the refresh transaction runs out of time after the token endpoint answered', async () => {
    const server = await fake({ tools: [], oauth: {} });
    const ctx = testContext(prisma, { refresh: { txTimeoutMs: 800 } });
    const { conn, before, row } = await signedInNearExpiry(ctx, server);
    // The authorization server answers (rotating the refresh token) after the advisory-lock transaction's budget ran out.
    server.oauth!.setTokenDelay(1_500);
    const token = await freshAccessToken(ctx, row, null);
    expect(server.oauth!.stats.refreshes).toBe(1);
    const stored = await storedOAuthSecret(conn.id);
    expect(stored.accessToken).toBe(token);
    expect(token).not.toBe(before.accessToken);
    expect(stored.refreshToken).not.toBe(before.refreshToken);
    // The stored refresh token is the live one: the next refresh succeeds with it.
    server.oauth!.setTokenDelay(0);
    const next = await freshAccessToken(testContext(prisma), await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } }), token);
    expect(next).not.toBe(token);
    expect(server.oauth!.stats).toMatchObject({ refreshes: 2, failedTokenRequests: 0 });
  }, 20_000);

  it('fix pass 2: a job deadline firing right after the token endpoint answered never cuts the write of the rotated token set', async () => {
    const server = await fake({ tools: [], oauth: {} });
    const ctx = testContext(prisma);
    const { conn, before, row } = await signedInNearExpiry(ctx, server);
    const abort = new AbortController();
    // The job's signal aborts once the token response is in hand, just before the token set is written.
    let transactions = 0;
    const abortingPrisma = new Proxy(prisma, {
      get(target, property) {
        if (property === '$transaction') {
          return (...args: Parameters<typeof prisma.$transaction>) => {
            if (++transactions === 2) abort.abort();
            return (target.$transaction as (...a: unknown[]) => unknown)(...args);
          };
        }
        const value: unknown = Reflect.get(target, property, target);
        return typeof value === 'function' ? (value as (...a: unknown[]) => unknown).bind(target) : value;
      },
    });
    const token = await freshAccessToken({ ...ctx, prisma: abortingPrisma }, row, null, abort.signal);
    expect(abort.signal.aborted).toBe(true);
    const stored = await storedOAuthSecret(conn.id);
    expect(stored).toMatchObject({ accessToken: token });
    expect(stored.refreshToken).not.toBe(before.refreshToken);
    expect(server.oauth!.stats.refreshes).toBe(1);
  });

  it('a refused refresh is error/auth_expired (REQ-15)', async () => {
    const server = await fake({ tools: [], oauth: { accessTokenTtlSeconds: 10 } });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createOAuthConnection(prisma, ctx, org, { url: server.url });
    const lane = testLane(ctx);
    await lane.drain();
    const { code } = server.oauth!.approve((await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).authorizeUrl!);
    await simulateCallback(prisma, ctx, conn, code);
    await lane.drain();
    server.oauth!.revokeRefreshTokens();
    const { jobId } = await enqueue(prisma, ctx, org.organizationId, { kind: 'mcp_sync_tools', connectionId: conn.id });
    await lane.drain();
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'auth_expired' });
    expect(await prisma.job.findUniqueOrThrow({ where: { id: jobId } })).toMatchObject({ status: 'dead', attempts: 1 });
  });

  it('a credential sealed under another key is error/key_unavailable, never a crash', async () => {
    const server = await fake({ tools: [], requireToken: TOKEN });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });
    await prisma.mcpConnection.update({ where: { id: conn.id }, data: { secretKeyVersion: 99 } });
    await testLane(ctx).drain();
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'key_unavailable' });
    expect(server.requests).toHaveLength(0);
  });
});

describe('lane housekeeping', () => {
  it('reaps an expired lease: back in line while attempts remain, else dead with a timeout status (AC-49)', async () => {
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: 'https://unused.example/mcp', token: TOKEN });
    const lane = testLane(ctx);
    const expired = { status: 'leased' as const, leaseToken: crypto.randomUUID(), leaseExpiresAt: new Date(Date.now() - 1000) };
    await prisma.job.update({ where: { id: conn.jobId }, data: { ...expired, attempts: 1 } });
    expect(await lane.reapExpiredLeases()).toBe(1);
    expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'queued', lastError: 'Lease expired' });
    await prisma.job.update({ where: { id: conn.jobId }, data: { ...expired, attempts: 3 } });
    await lane.reapExpiredLeases();
    expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'dead' });
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'timeout' });
  });

  it('a job past its deadline is retried, and its late result is not written', async () => {
    const slowTools = clickupFakeTools(clickupData()).map((tool) =>
      tool.name === 'clickup_get_workspace_hierarchy' ? { ...tool, handler: (args: Record<string, unknown>) => new Promise((resolve) => setTimeout(() => resolve(clickupFakeTools(clickupData())[0]!.handler!(args)), 1_500)) } : tool,
    );
    const server = await fake({ tools: slowTools, requireToken: TOKEN });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });
    await testLane(ctx).drain(1);
    const discovery = await prisma.job.findFirstOrThrow({ where: { queue: ctx.queue, kind: 'board_sync' } });
    const lane = testLane(ctx, { deadlineMs: 300 });
    const [claimed] = await lane.claim(1);
    expect(claimed?.id).toBe(discovery.id);
    expect(await lane.process(claimed!)).toBe('retry');
    expect(await prisma.job.findUniqueOrThrow({ where: { id: discovery.id } })).toMatchObject({ status: 'queued', lastError: 'board_sync: timeout' });
    // F4: the deadline aborts the request in flight instead of leaving it to run to the session's call timeout.
    await new Promise((resolve) => setTimeout(resolve, 100));
    expect(server.inFlight).toBe(0);
    await new Promise((resolve) => setTimeout(resolve, 1_700));
    expect(await prisma.externalBoard.count({ where: { connectionId: conn.id } })).toBe(0);
  });

  it('S1: a job that timed out twice is dead (timeouts get two attempts, not three)', async () => {
    const hang = await startHangingServer();
    try {
      const ctx = testContext(prisma);
      const org = await createOrg(prisma);
      const conn = await createBearerConnection(prisma, ctx, org, { url: hang.url, token: TOKEN });
      const lane = testLane(ctx, { deadlineMs: 200 });
      const [first] = await lane.claim(1);
      expect(await lane.process(first!)).toBe('retry');
      await prisma.job.update({ where: { id: conn.jobId }, data: { runAfter: new Date() } });
      const [second] = await lane.claim(1);
      expect(second).toMatchObject({ id: conn.jobId, attempts: 2, maxAttempts: 3 });
      expect(await lane.process(second!)).toBe('dead');
      expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'dead', lastError: 'mcp_sync_tools: timeout' });
      expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'error', statusCode: 'timeout' });
    } finally {
      await hang.close();
    }
  });

  it('fix pass 2: a job whose final write commits just after the deadline is done, with no timeout status written over it', async () => {
    const server = await fake({ tools: [{ name: 'only_tool', handler: () => 'ok' }], requireToken: TOKEN });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const conn = await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });
    // The last timeout attempt: a DeadlineError now would be dead with error/timeout.
    await prisma.job.update({ where: { id: conn.jobId }, data: { attempts: 1 } });
    const tool = await prisma.mcpTool.create({
      data: { organizationId: org.organizationId, connectionId: conn.id, name: 'old_tool', inputSchema: {}, discoveredAt: new Date() },
    });
    // Another transaction holds the old tool row, so the job's write (past its last deadline check) waits on it.
    let release!: () => void;
    const released = new Promise<void>((resolve) => (release = resolve));
    let held!: () => void;
    const isHeld = new Promise<void>((resolve) => (held = resolve));
    const holder = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM "McpTool" WHERE id = ${tool.id}::uuid FOR UPDATE`;
        held();
        await released;
      },
      { timeout: 10_000 },
    );
    await isHeld;
    const lane = testLane(ctx, { deadlineMs: 1_000 });
    const [claimed] = await lane.claim(1);
    expect(claimed).toMatchObject({ id: conn.jobId, attempts: 2 });
    const outcome = lane.process(claimed!);
    await sleep(1_400);
    release();
    await holder;
    expect(await outcome).toBe('done');
    expect(await prisma.job.findUniqueOrThrow({ where: { id: conn.jobId } })).toMatchObject({ status: 'done' });
    expect(await prisma.mcpConnection.findUniqueOrThrow({ where: { id: conn.id } })).toMatchObject({ status: 'connected', statusCode: null });
    expect((await prisma.mcpTool.findMany({ where: { connectionId: conn.id } })).map((row) => row.name)).toEqual(['only_tool']);
  }, 20_000);

  it('queues one daily re-check for a connection checked over 24 h ago, none for a recent one (AC-22)', async () => {
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    const old = await createBearerConnection(prisma, ctx, org, { url: 'https://old.example/mcp', token: TOKEN, status: 'connected' });
    const recent = await createBearerConnection(prisma, ctx, org, { url: 'https://recent.example/mcp', token: TOKEN, status: 'connected' });
    await prisma.job.updateMany({ where: { queue: ctx.queue }, data: { status: 'done' } });
    await prisma.mcpConnection.update({ where: { id: old.id }, data: { lastCheckedAt: new Date(Date.now() - 25 * 3600_000) } });
    await prisma.mcpConnection.update({ where: { id: recent.id }, data: { lastCheckedAt: new Date(Date.now() - 3600_000) } });
    const lane = testLane(ctx);
    await lane.queueDailyRechecks();
    await lane.queueDailyRechecks();
    const queued = await prisma.job.findMany({ where: { queue: ctx.queue, status: 'queued' } });
    expect(queued.map((job) => job.payload)).toEqual([{ connectionId: old.id }]);
  });

  it('holds at most `concurrency` jobs at once while running (AC-49)', async () => {
    const slow = { name: 'slow_tool', handler: () => 'ok' };
    const server = await fake({ tools: [slow], requireToken: TOKEN });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    for (let i = 0; i < 5; i++) await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });
    const lane = testLane(ctx);
    let peak = 0;
    lane.start();
    const deadline = Date.now() + 15_000;
    while (Date.now() < deadline) {
      peak = Math.max(peak, lane.inFlight);
      if ((await prisma.job.count({ where: { queue: ctx.queue, status: { in: ['queued', 'leased'] } } })) === 0) break;
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    await lane.stop();
    expect(peak).toBeLessThanOrEqual(2);
    expect(await prisma.mcpConnection.count({ where: { organizationId: org.organizationId, status: 'connected' } })).toBe(5);
  });

  it('job payloads hold ids only, and no log line carries the token (AC-43)', async () => {
    const server = await fake({ tools: clickupFakeTools(clickupData()), requireToken: TOKEN });
    const ctx = testContext(prisma);
    const org = await createOrg(prisma);
    await createBearerConnection(prisma, ctx, org, { url: server.url, token: TOKEN });
    await createBearerConnection(prisma, ctx, org, { url: server.url, token: 'pk_wrong_token_0002' });
    await testLane(ctx).drain();
    const jobs = await prisma.job.findMany({ where: { queue: ctx.queue } });
    for (const job of jobs) expect(Object.keys(job.payload as object).every((key) => ['connectionId', 'boardId', 'requestId'].includes(key))).toBe(true);
    const surfaces = JSON.stringify([jobs, ctx.lines]);
    expect(ctx.lines.length).toBeGreaterThan(0);
    for (const value of [TOKEN, 'pk_wrong_token_0002', server.url, createHash('sha256').update(TOKEN).digest('hex')]) expect(surfaces).not.toContain(value);
  });
});
