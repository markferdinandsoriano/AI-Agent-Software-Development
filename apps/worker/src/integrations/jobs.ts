import { createHash } from 'node:crypto';
import type { McpConnection, Prisma } from '@aico/database';
import { buildAuthorizeUrl, createOAuthFetch, createPkce, discoverOAuth, exchangeCode, type McpToolInfo, oauthMetadataSchema, registerClient } from '@aico/mcp-client';
import { enqueueIntegrationJob } from '@aico/orchestration';
import { AUDIT_ACTIONS, type BoardProvider, type McpStatusDetail } from '@aico/shared';
import { type IntegrationsContext, type JobResult, type JobRun, TX_OPTIONS } from './context.ts';
import { DeadlineError } from './failures.ts';
import { lockConnection, openConnectionSecret, openSealed, pendingSchema, seal, sealedColumns, withConnectionSession } from './secrets.ts';

/**
 * Connection jobs of the integrations lane (ADR 0019): tool sync, OAuth discovery and OAuth exchange. Each reads the
 * connection at start, talks to the server without holding a lock, then writes in one transaction under the
 * connection's row lock, and only if the connection still exists, is not disabled and kept its credential revision
 * (A-11: otherwise StaleConnectionError, and the lane re-queues the job). Job payloads and logs carry ids only.
 */

type Tx = Prisma.TransactionClient;

export function assertLive(run: JobRun): void {
  if (run.signal.aborted) throw new DeadlineError();
}

/** The connection a job is about, scoped to the job's organization; null when gone. */
export async function loadConnection(ctx: IntegrationsContext, run: JobRun): Promise<McpConnection | null> {
  const conn = await ctx.prisma.mcpConnection.findFirst({ where: { id: run.claimed.job.connectionId, organizationId: run.claimed.organizationId } });
  run.revision = conn?.credentialRevision ?? null;
  return conn;
}

/** Locks the connection for the job's write: null when gone or disabled; throws when stale or past the deadline. */
export async function lockForWrite(tx: Tx, run: JobRun, revision: number): Promise<McpConnection | null> {
  const row = await lockConnection(tx, { connectionId: run.claimed.job.connectionId, organizationId: run.claimed.organizationId, revision });
  assertLive(run);
  return row;
}

/** OAuth traffic of one job: the job's deadline aborts a request in flight (F4). */
const oauthFetch = (ctx: IntegrationsContext, run: JobRun) => createOAuthFetch({ allowLoopback: ctx.allowLoopback, ...(ctx.lookup ? { lookup: ctx.lookup } : {}), signal: run.signal });

// ---------------------------------------------------------------------------------------------------------------------
// mcp_sync_tools

/**
 * REQ-6: `initialize` + `tools/list` (all pages, at most 500), the connection's tools replaced in one transaction,
 * server name and version stored, status `connected`, the board provider detected unless an admin set it; when the
 * provider has an adapter, board discovery is queued (REQ-17).
 */
export async function runSyncTools(ctx: IntegrationsContext, run: JobRun): Promise<JobResult> {
  const conn = await loadConnection(ctx, run);
  if (!conn) return { outcome: 'missing' };
  if (conn.status === 'disabled') return { outcome: 'disabled' };
  if (conn.status === 'pending_auth' || conn.secretCiphertext === null) return { outcome: 'no_credential' };

  const { serverInfo, list } = await withConnectionSession(ctx, conn, async (session) => ({ serverInfo: session.serverInfo, list: await session.listTools() }), { signal: run.signal });
  assertLive(run);
  const now = new Date();
  return ctx.prisma.$transaction(async (tx) => {
    const row = await lockForWrite(tx, run, conn.credentialRevision);
    if (!row) return { outcome: 'gone' };
    const provider: BoardProvider = row.boardProviderSetByAdmin ? row.boardProvider : ctx.registry.detect(list.tools);
    await tx.mcpTool.deleteMany({ where: { connectionId: row.id } });
    await tx.mcpTool.createMany({ data: list.tools.map((tool) => toolRow(row, tool, now)) });
    // A provider that changed on its own (the server's tools changed) invalidates the boards of the old one.
    if (provider !== row.boardProvider) await tx.externalBoard.deleteMany({ where: { connectionId: row.id } });
    await tx.mcpConnection.update({
      where: { id: row.id },
      data: {
        status: 'connected',
        statusCode: null,
        serverName: serverInfo.name,
        serverVersion: serverInfo.version,
        toolsTruncated: list.truncated,
        lastCheckedAt: now,
        boardProvider: provider,
      },
    });
    let boardDiscovery = false;
    if (provider !== 'none' && ctx.registry.get(provider)) {
      boardDiscovery = (await enqueueIntegrationJob(tx, { organizationId: row.organizationId, queue: ctx.queue, job: { kind: 'board_sync', connectionId: row.id, boardId: null } })).enqueued;
    }
    return { outcome: 'connected', counts: { tools: list.tools.length, boardDiscovery: boardDiscovery ? 1 : 0 } };
  }, TX_OPTIONS);
}

function toolRow(conn: McpConnection, tool: McpToolInfo, discoveredAt: Date): Prisma.McpToolCreateManyInput {
  return {
    organizationId: conn.organizationId,
    connectionId: conn.id,
    name: tool.name,
    title: tool.title,
    description: tool.description,
    inputSchema: tool.inputSchema as Prisma.InputJsonObject,
    readOnlyHint: tool.readOnlyHint,
    destructiveHint: tool.destructiveHint,
    discoveredAt,
  };
}

// ---------------------------------------------------------------------------------------------------------------------
// mcp_oauth_discover

/**
 * REQ-4: metadata discovery, client registration (unless a client id is configured), PKCE; the verifier is sealed with
 * the state in `pending*`, and the sign-in link (it carries `state`; only its initiator sees it) is stored.
 */
export async function runOAuthDiscover(ctx: IntegrationsContext, run: JobRun): Promise<JobResult> {
  const conn = await loadConnection(ctx, run);
  if (!conn) return { outcome: 'missing' };
  if (conn.authType !== 'oauth' || conn.status !== 'pending_auth' || conn.oauthStateHash === null) return { outcome: 'not_pending' };
  const pendingText = openSealed(ctx.keys, conn, 'pending');
  if (pendingText === null) return { outcome: 'not_pending' };
  const pending = pendingSchema.parse(JSON.parse(pendingText));
  if (createHash('sha256').update(pending.state).digest('hex') !== conn.oauthStateHash) return { outcome: 'not_pending' };
  // A pre-registered client secret travels in `pending` (new sign-in) or stays in `secret` (sign in again).
  const stored = openConnectionSecret(ctx.keys, conn);
  const clientSecret = pending.clientSecret ?? (stored?.kind === 'oauth' ? stored.secret.clientSecret : null) ?? null;

  const f = oauthFetch(ctx, run);
  const meta = await discoverOAuth(conn.url, f, { allowLoopback: ctx.allowLoopback });
  const client = conn.oauthClientId ? { clientId: conn.oauthClientId, clientSecret } : await registerClient(meta, ctx.redirectUri, f);
  const pkce = createPkce();
  const authorizeUrl = buildAuthorizeUrl(meta, { clientId: client.clientId, redirectUri: ctx.redirectUri, state: pending.state, challenge: pkce.challenge });
  assertLive(run);
  return ctx.prisma.$transaction(async (tx) => {
    const row = await lockForWrite(tx, run, conn.credentialRevision);
    if (!row) return { outcome: 'gone' };
    if (row.status !== 'pending_auth' || row.oauthStateHash !== conn.oauthStateHash) return { outcome: 'not_pending' };
    const sealedPending = seal(ctx.keys, row, 'pending', JSON.stringify({ state: pending.state, verifier: pkce.verifier, ...(client.clientSecret ? { clientSecret: client.clientSecret } : {}) }));
    await tx.mcpConnection.update({
      where: { id: row.id },
      data: { oauthMetadata: { ...meta }, oauthClientId: client.clientId, authorizeUrl, ...sealedColumns('pending', sealedPending) },
    });
    return { outcome: 'ready' };
  }, TX_OPTIONS);
}

// ---------------------------------------------------------------------------------------------------------------------
// mcp_oauth_exchange

/**
 * REQ-5: the sealed code and verifier → tokens, sealed in `secret*`; the pending sign-in is erased, the credential
 * revision moves on, status `connecting`, audit `mcp_connection.authorized` (actor: the admin who signed in), and a tool
 * sync is queued.
 */
export async function runOAuthExchange(ctx: IntegrationsContext, run: JobRun): Promise<JobResult> {
  const conn = await loadConnection(ctx, run);
  if (!conn) return { outcome: 'missing' };
  if (conn.authType !== 'oauth' || conn.status !== 'pending_auth' || conn.oauthCodeCiphertext === null) return { outcome: 'not_pending' };
  const code = openSealed(ctx.keys, conn, 'oauthCode');
  const pendingText = openSealed(ctx.keys, conn, 'pending');
  const meta = oauthMetadataSchema.safeParse(conn.oauthMetadata);
  if (!code || pendingText === null || !meta.success || !conn.oauthClientId) return { outcome: 'not_pending' };
  const pending = pendingSchema.parse(JSON.parse(pendingText));
  if (!pending.verifier) return { outcome: 'not_pending' };

  const tokens = await exchangeCode(meta.data, { clientId: conn.oauthClientId, clientSecret: pending.clientSecret ?? null, code, verifier: pending.verifier, redirectUri: ctx.redirectUri }, oauthFetch(ctx, run));
  assertLive(run);
  return ctx.prisma.$transaction(async (tx) => {
    const row = await lockForWrite(tx, run, conn.credentialRevision);
    if (!row) return { outcome: 'gone' };
    if (row.status !== 'pending_auth' || row.oauthCodeCiphertext === null) return { outcome: 'not_pending' };
    const secret = { accessToken: tokens.accessToken, refreshToken: tokens.refreshToken, expiresAt: tokens.expiresAt, clientSecret: pending.clientSecret ?? null };
    await tx.mcpConnection.update({
      where: { id: row.id },
      data: {
        ...sealedColumns('secret', seal(ctx.keys, row, 'secret', JSON.stringify(secret))),
        secretLast4: null,
        ...sealedColumns('pending', null),
        ...sealedColumns('oauthCode', null),
        oauthStateHash: null,
        oauthStateExpiresAt: null,
        authorizeUrl: null,
        status: 'connecting',
        statusCode: null,
        credentialRevision: { increment: 1 },
      },
    });
    await tx.auditLog.create({
      data: {
        organizationId: row.organizationId,
        actorUserId: row.oauthStartedById,
        action: AUDIT_ACTIONS.MCP_CONNECTION_AUTHORIZED,
        targetType: 'mcp_connection',
        targetId: row.id,
        metadata: { connectionId: row.id, name: row.name, host: new URL(row.url).host },
      },
    });
    await enqueueIntegrationJob(tx, { organizationId: row.organizationId, queue: ctx.queue, job: { kind: 'mcp_sync_tools', connectionId: row.id } });
    return { outcome: 'authorized' };
  }, TX_OPTIONS);
}

// ---------------------------------------------------------------------------------------------------------------------
// Terminal failures of connection jobs

/**
 * The connection's status after a connection job failed for good: `error` with the code. A failed sign-in step also
 * erases the pending sign-in (state, verifier, code, link), so a stale callback cannot complete it. Skipped when the
 * connection is gone, disabled or its credential changed meanwhile.
 */
export async function failConnection(ctx: IntegrationsContext, run: JobRun, code: McpStatusDetail): Promise<void> {
  const signIn = run.claimed.job.kind === 'mcp_oauth_discover' || run.claimed.job.kind === 'mcp_oauth_exchange';
  await ctx.prisma.$transaction(async (tx) => {
    const row = await tx.mcpConnection.findFirst({ where: { id: run.claimed.job.connectionId, organizationId: run.claimed.organizationId }, select: { id: true, credentialRevision: true } });
    if (!row) return;
    // A job that failed before reading the connection has nothing stale to guard against.
    const revision = run.revision ?? row.credentialRevision;
    const locked = await lockConnection(tx, { connectionId: row.id, organizationId: run.claimed.organizationId, revision }).catch(() => null);
    if (!locked) return;
    await tx.mcpConnection.update({
      where: { id: locked.id },
      data: {
        status: 'error',
        statusCode: code,
        lastCheckedAt: new Date(),
        ...(signIn
          ? { ...sealedColumns('pending', null), ...sealedColumns('oauthCode', null), oauthStateHash: null, oauthStateExpiresAt: null, authorizeUrl: null }
          : {}),
      },
    });
  }, TX_OPTIONS);
}
