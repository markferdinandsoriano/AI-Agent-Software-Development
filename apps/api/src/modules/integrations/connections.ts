import { randomBytes } from 'node:crypto';
import { CredentialDecryptError, type CredentialKeys, decryptSecret, encryptSecret, mcpConnectionAad, type SealedSecret, secretLast4 } from '@aico/credentials';
import type { Prisma, PrismaClient } from '@aico/database';
import { enqueueIntegrationJob, type IntegrationJob } from '@aico/orchestration/control';
import {
  AUDIT_ACTIONS,
  BOARD_PROVIDER_META,
  BOARD_PROVIDER_REQUIRED_TOOLS,
  type CreateMcpConnectionBody,
  type EnqueueResponse,
  INTEGRATION_LIMITS,
  type McpConnectionDetail,
  type McpOauthCallbackBody,
  type McpToolDetail,
  type UpdateMcpConnectionBody,
} from '@aico/shared';
import { recordAudit } from '../../lib/audit.ts';
import { notFound } from '../../lib/errors.ts';
import { lockMcpConnection, lockOrganization } from '../../lib/locks.ts';
import type { OrgContext } from '../../plugins/auth.ts';
import { type IntegrationsContext, oauthCallbackInvalid, refusal, requireKeys, sha256Hex } from './common.ts';
import { boardSelect, connectionDetailSelect, connectionSelect, hostOf, toConnectionDetailDto, toConnectionDto, toolSummarySelect, toToolDetail } from './mappers.ts';

/**
 * MCP connections (ADR 0019, REQ-3–13). Reads: any member. Mutations: ADMIN+, each in one transaction with its audit
 * row: lock(s) → checks → write → enqueue → audit. Lock order: organization, then connection (as the queue does).
 * The API seals secrets and never contacts the server: the worker's integrations lane does (REQ-37).
 *
 * Sealed JSON shapes the worker reads (AAD `mcp_connection:<organizationId>:<connectionId>:<column group>`):
 * - `secret*`: `{ bearer }` for a bearer connection (the worker writes `{accessToken, …}` for OAuth);
 * - `pending*`: `{ state, clientSecret? }` while sign-in is pending (discovery adds the PKCE verifier);
 * - `oauthCode*`: the callback's authorization code, as a plain string.
 */

type Tx = Prisma.TransactionClient;

const sealedColumns = (prefix: 'secret' | 'pending' | 'oauthCode', sealed: SealedSecret | null) => ({
  [`${prefix}Ciphertext`]: sealed ? new Uint8Array(sealed.ciphertext) : null,
  [`${prefix}Iv`]: sealed ? new Uint8Array(sealed.iv) : null,
  [`${prefix}Tag`]: sealed ? new Uint8Array(sealed.tag) : null,
  [`${prefix}KeyVersion`]: sealed ? sealed.keyVersion : null,
});

/** A new sign-in: 32 random bytes of state (base64url), stored only as sha256 and sealed in `pending*` (REQ-5). */
function newSignIn(keys: CredentialKeys, ctx: OrgContext, connectionId: string, clientSecret: string | undefined) {
  const state = randomBytes(32).toString('base64url');
  const pending = encryptSecret(keys, mcpConnectionAad(ctx.organizationId, connectionId, 'pending'), JSON.stringify(clientSecret ? { state, clientSecret } : { state }));
  return {
    oauthStateHash: sha256Hex(state),
    oauthStateExpiresAt: new Date(Date.now() + INTEGRATION_LIMITS.oauthStateTtlMs),
    oauthStartedById: ctx.userId,
    ...sealedColumns('pending', pending),
  };
}

async function enqueue(tx: Tx, context: IntegrationsContext, organizationId: string, job: IntegrationJob): Promise<boolean> {
  return (await enqueueIntegrationJob(tx, { organizationId, job, queue: context.queue })).enqueued;
}

export async function loadConnectionDetail(db: Tx | PrismaClient, ctx: OrgContext, id: string): Promise<McpConnectionDetail> {
  const row = await db.mcpConnection.findFirst({ where: { id, organizationId: ctx.organizationId }, select: connectionDetailSelect });
  if (!row) throw notFound('MCP server');
  const tools = await db.mcpTool.findMany({ where: { connectionId: id, organizationId: ctx.organizationId }, select: toolSummarySelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  const boards = await db.externalBoard.findMany({ where: { connectionId: id, organizationId: ctx.organizationId }, select: boardSelect, orderBy: [{ name: 'asc' }, { id: 'asc' }] });
  return toConnectionDetailDto(row, ctx, tools, boards, new Date());
}

export async function listConnections(prisma: PrismaClient, ctx: OrgContext, context: IntegrationsContext) {
  const rows = await prisma.mcpConnection.findMany({
    where: { organizationId: ctx.organizationId },
    select: connectionSelect,
    orderBy: [{ name: 'asc' }, { id: 'asc' }],
  });
  return { items: rows.map((row) => toConnectionDto(row, ctx)), credentialsConfigured: context.keys !== null };
}

export async function getTool(prisma: PrismaClient, ctx: OrgContext, connectionId: string, toolId: string): Promise<McpToolDetail> {
  const row = await prisma.mcpTool.findFirst({
    where: { id: toolId, connectionId, organizationId: ctx.organizationId },
    select: { ...toolSummarySelect, inputSchema: true, discoveredAt: true },
  });
  if (!row) throw notFound('Tool');
  return toToolDetail(row);
}

async function assertNameFree(tx: Tx, organizationId: string, name: string, exceptId?: string): Promise<void> {
  const taken = await tx.mcpConnection.findFirst({ where: { organizationId, name, ...(exceptId ? { id: { not: exceptId } } : {}) }, select: { id: true } });
  if (taken) throw refusal(409, 'name_taken', 'Another MCP server in this organization already has this name.');
}

/** REQ-3, REQ-4, REQ-13: bearer → `connecting` + tool sync; OAuth → `pending_auth` + discovery. 201 detail. */
export async function createConnection(
  prisma: PrismaClient,
  ctx: OrgContext,
  context: IntegrationsContext,
  body: CreateMcpConnectionBody,
  ip: string | null,
): Promise<McpConnectionDetail> {
  const keys = requireKeys(context);
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const count = await tx.mcpConnection.count({ where: { organizationId: ctx.organizationId } });
    if (count >= INTEGRATION_LIMITS.connectionsPerOrg) {
      throw refusal(409, 'connection_limit', `An organization can connect at most ${INTEGRATION_LIMITS.connectionsPerOrg} MCP servers.`, { limit: INTEGRATION_LIMITS.connectionsPerOrg });
    }
    await assertNameFree(tx, ctx.organizationId, body.name);
    const { id } = await tx.mcpConnection.create({
      data: {
        organizationId: ctx.organizationId,
        name: body.name,
        url: body.url,
        authType: body.authType,
        status: body.authType === 'bearer' ? 'connecting' : 'pending_auth',
        createdById: ctx.userId,
        ...(body.authType === 'oauth' ? { oauthClientId: body.clientId ?? null } : {}),
      },
      select: { id: true },
    });
    // The AAD binds the secret to this row's id, so it is sealed once the id exists.
    if (body.authType === 'bearer') {
      const sealed = encryptSecret(keys, mcpConnectionAad(ctx.organizationId, id, 'secret'), JSON.stringify({ bearer: body.token }));
      await tx.mcpConnection.update({ where: { id }, data: { ...sealedColumns('secret', sealed), secretLast4: secretLast4(body.token) } });
      await enqueue(tx, context, ctx.organizationId, { kind: 'mcp_sync_tools', connectionId: id });
    } else {
      await tx.mcpConnection.update({ where: { id }, data: newSignIn(keys, ctx, id, body.clientSecret) });
      await enqueue(tx, context, ctx.organizationId, { kind: 'mcp_oauth_discover', connectionId: id });
    }
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MCP_CONNECTION_CREATED,
      targetType: 'mcp_connection',
      targetId: id,
      metadata: { connectionId: id, name: body.name, host: hostOf(body.url), authType: body.authType },
      ip,
    });
    return loadConnectionDetail(tx, ctx, id);
  });
}

async function lockedConnection(tx: Tx, ctx: OrgContext, id: string) {
  if (!(await lockMcpConnection(tx, ctx.organizationId, id))) throw notFound('MCP server');
  return tx.mcpConnection.findUniqueOrThrow({
    where: { id },
    select: { id: true, name: true, url: true, authType: true, status: true, boardProvider: true, boardProviderSetByAdmin: true, secretKeyVersion: true },
  });
}

/** REQ-11: a provider override needs the adapter (recorded) and every tool it calls in the stored tool list. */
async function assertProviderTools(tx: Tx, organizationId: string, connectionId: string, provider: Exclude<UpdateMcpConnectionBody['boardProvider'], undefined | 'none'>) {
  const required = BOARD_PROVIDER_REQUIRED_TOOLS[provider];
  const present = await tx.mcpTool.count({ where: { organizationId, connectionId, name: { in: [...required] } } });
  if (!BOARD_PROVIDER_META[provider].importSupported || present < required.length) {
    throw refusal(409, 'provider_tools_missing', `This server does not list the tools ${BOARD_PROVIDER_META[provider].label} import needs.`, {
      provider,
    });
  }
}

/**
 * PATCH (REQ-9–11): rename, replace the bearer token (re-sealed, revision + 1, `connecting`, tool sync), override the
 * board provider (old boards and items deleted; imports keep their snapshots; discovery queued), enable or disable.
 * A request that changes nothing writes nothing.
 */
export async function updateConnection(
  prisma: PrismaClient,
  ctx: OrgContext,
  context: IntegrationsContext,
  id: string,
  body: UpdateMcpConnectionBody,
  ip: string | null,
): Promise<McpConnectionDetail> {
  return prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const row = await lockedConnection(tx, ctx, id);
    const data: Prisma.McpConnectionUpdateInput = {};
    const changes: string[] = [];
    let status = row.status;
    let hasSecret = row.secretKeyVersion !== null;
    let credentialChanged = false;

    if (body.name !== undefined && body.name !== row.name) {
      await assertNameFree(tx, ctx.organizationId, body.name, id);
      data.name = body.name;
      changes.push('name');
    }
    if (body.token !== undefined) {
      if (row.authType !== 'bearer') throw refusal(400, 'not_bearer', 'This server signs in with OAuth: use Sign in again instead of a token.');
      const keys = requireKeys(context);
      const sealed = encryptSecret(keys, mcpConnectionAad(ctx.organizationId, id, 'secret'), JSON.stringify({ bearer: body.token }));
      Object.assign(data, sealedColumns('secret', sealed), { secretLast4: secretLast4(body.token) });
      hasSecret = true;
      credentialChanged = true;
      if (status !== 'disabled') status = 'connecting';
      changes.push('token');
    }
    if (body.enabled === false && status !== 'disabled') {
      status = 'disabled';
      changes.push('enabled');
    } else if (body.enabled === true && row.status === 'disabled') {
      // An OAuth connection that never finished sign-in waits for Sign in again.
      status = hasSecret ? 'connecting' : 'pending_auth';
      changes.push('enabled');
    }
    let providerChanged = false;
    if (body.boardProvider !== undefined && (body.boardProvider !== row.boardProvider || !row.boardProviderSetByAdmin)) {
      if (body.boardProvider !== 'none') await assertProviderTools(tx, ctx.organizationId, id, body.boardProvider);
      providerChanged = body.boardProvider !== row.boardProvider;
      data.boardProvider = body.boardProvider;
      data.boardProviderSetByAdmin = true;
      changes.push('boardProvider');
    }
    if (changes.length === 0) return loadConnectionDetail(tx, ctx, id);

    if (status !== row.status) {
      data.status = status;
      data.statusCode = null;
    } else if (credentialChanged) {
      data.statusCode = null;
    }
    // A-11: results of jobs that read the old credential are discarded by the worker.
    if (credentialChanged) data.credentialRevision = { increment: 1 };
    await tx.mcpConnection.update({ where: { id }, data });
    // REQ-11: another provider's boards mean nothing to the new adapter (items cascade; imports keep snapshots).
    if (providerChanged) await tx.externalBoard.deleteMany({ where: { organizationId: ctx.organizationId, connectionId: id } });

    if (status === 'connecting' && (credentialChanged || row.status === 'disabled')) {
      await enqueue(tx, context, ctx.organizationId, { kind: 'mcp_sync_tools', connectionId: id });
    }
    if (providerChanged && body.boardProvider !== 'none' && status !== 'disabled') {
      await enqueue(tx, context, ctx.organizationId, { kind: 'board_sync', connectionId: id, boardId: null });
    }
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MCP_CONNECTION_UPDATED,
      targetType: 'mcp_connection',
      targetId: id,
      metadata: {
        connectionId: id,
        name: body.name !== undefined && changes.includes('name') ? body.name : row.name,
        changes,
        ...(changes.includes('name') ? { from: row.name, to: body.name ?? row.name } : {}),
        ...(changes.includes('boardProvider') ? { provider: body.boardProvider ?? row.boardProvider } : {}),
        ...(changes.includes('enabled') ? { enabled: status !== 'disabled' } : {}),
      },
      ip,
    });
    return loadConnectionDetail(tx, ctx, id);
  });
}

/** REQ-8, REQ-43: Test connection queues one tool sync (or reports the pending one). */
export async function testConnection(prisma: PrismaClient, ctx: OrgContext, context: IntegrationsContext, id: string, ip: string | null): Promise<EnqueueResponse> {
  return prisma.$transaction(async (tx) => {
    const row = await lockedConnection(tx, ctx, id);
    if (row.status === 'disabled') throw refusal(409, 'connection_disabled', 'This MCP server is disabled. Enable it first.');
    const enqueued = await enqueue(tx, context, ctx.organizationId, { kind: 'mcp_sync_tools', connectionId: id });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MCP_CONNECTION_TEST_REQUESTED,
      targetType: 'mcp_connection',
      targetId: id,
      metadata: { connectionId: id, name: row.name, enqueued },
      ip,
    });
    return { enqueued };
  });
}

/**
 * The pre-registered client secret of a pending sign-in, carried into the new one. Only the API's own `pending*` value
 * is opened (never the token blob); after a finished sign-in the worker keeps the client secret with the tokens.
 */
function pendingClientSecret(keys: CredentialKeys, organizationId: string, row: { id: string; pendingCiphertext: Uint8Array | null; pendingIv: Uint8Array | null; pendingTag: Uint8Array | null; pendingKeyVersion: number | null }): string | undefined {
  if (!row.pendingCiphertext || !row.pendingIv || !row.pendingTag || row.pendingKeyVersion === null) return undefined;
  try {
    const opened = JSON.parse(
      decryptSecret(keys, mcpConnectionAad(organizationId, row.id, 'pending'), {
        ciphertext: Buffer.from(row.pendingCiphertext),
        iv: Buffer.from(row.pendingIv),
        tag: Buffer.from(row.pendingTag),
        keyVersion: row.pendingKeyVersion,
      }),
    ) as { clientSecret?: unknown };
    return typeof opened.clientSecret === 'string' ? opened.clientSecret : undefined;
  } catch (error) {
    if (error instanceof CredentialDecryptError || error instanceof SyntaxError) return undefined;
    throw error;
  }
}

/** REQ-9: Sign in again (OAuth only): a new state, `pending_auth`, discovery queued; the old code and link are dropped. */
export async function reauthorizeConnection(prisma: PrismaClient, ctx: OrgContext, context: IntegrationsContext, id: string, ip: string | null): Promise<EnqueueResponse> {
  return prisma.$transaction(async (tx) => {
    const row = await lockedConnection(tx, ctx, id);
    if (row.authType !== 'oauth') throw refusal(409, 'not_oauth', 'This server uses an API token: replace the token instead.');
    if (row.status === 'disabled') throw refusal(409, 'connection_disabled', 'This MCP server is disabled. Enable it first.');
    const keys = requireKeys(context);
    const pending = await tx.mcpConnection.findUniqueOrThrow({
      where: { id },
      select: { id: true, pendingCiphertext: true, pendingIv: true, pendingTag: true, pendingKeyVersion: true },
    });
    await tx.mcpConnection.update({
      where: { id },
      data: {
        ...newSignIn(keys, ctx, id, pendingClientSecret(keys, ctx.organizationId, pending)),
        ...sealedColumns('oauthCode', null),
        status: 'pending_auth',
        statusCode: null,
        authorizeUrl: null,
        credentialRevision: { increment: 1 },
      },
    });
    const enqueued = await enqueue(tx, context, ctx.organizationId, { kind: 'mcp_oauth_discover', connectionId: id });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MCP_CONNECTION_REAUTHORIZE_REQUESTED,
      targetType: 'mcp_connection',
      targetId: id,
      metadata: { connectionId: id, name: row.name },
      ip,
    });
    return { enqueued };
  });
}

/** REQ-12: tools, boards, items and detail requests go with it; imports keep their snapshots (connectionId null). */
export async function deleteConnection(prisma: PrismaClient, ctx: OrgContext, id: string, ip: string | null): Promise<void> {
  await prisma.$transaction(async (tx) => {
    await lockOrganization(tx, ctx.organizationId);
    const row = await lockedConnection(tx, ctx, id);
    await tx.mcpConnection.delete({ where: { id } });
    await recordAudit(tx, {
      organizationId: ctx.organizationId,
      actorUserId: ctx.userId,
      action: AUDIT_ACTIONS.MCP_CONNECTION_DELETED,
      targetType: 'mcp_connection',
      targetId: id,
      metadata: { connectionId: id, name: row.name, host: hostOf(row.url), authType: row.authType, provider: row.boardProvider },
      ip,
    });
  });
}

/**
 * POST /mcp-connections/oauth/callback (REQ-5, C-4): the web route handler forwards the provider's redirect. The state
 * must belong to a connection of the caller's active organization, be unexpired and unused, and the caller must be
 * the admin who started sign-in. Then the code is sealed, the state invalidated (single use) and the exchange queued.
 * A provider `error` with a valid state ends sign-in (`error`/`oauth_denied`) and still answers the generic 400.
 */
export async function completeOauthCallback(
  prisma: PrismaClient,
  ctx: OrgContext,
  context: IntegrationsContext,
  body: McpOauthCallbackBody,
): Promise<{ connectionId: string }> {
  const stateHash = sha256Hex(body.state);
  const outcome = await prisma.$transaction(async (tx): Promise<{ connectionId: string } | 'denied'> => {
    const locked = await tx.$queryRaw<{ id: string }[]>`
      SELECT id FROM "McpConnection" WHERE "oauthStateHash" = ${stateHash} AND "organizationId" = ${ctx.organizationId}::uuid FOR NO KEY UPDATE`;
    const id = locked[0]?.id;
    if (!id) throw oauthCallbackInvalid();
    const row = await tx.mcpConnection.findUniqueOrThrow({
      where: { id },
      select: { status: true, oauthStateExpiresAt: true, oauthStartedById: true, authorizeUrl: true },
    });
    const usable =
      row.status === 'pending_auth' &&
      row.oauthStartedById === ctx.userId &&
      row.oauthStateExpiresAt !== null &&
      row.oauthStateExpiresAt.getTime() > Date.now() &&
      row.authorizeUrl !== null;
    if (!usable) throw oauthCallbackInvalid();
    if (body.error !== undefined) {
      await tx.mcpConnection.update({
        where: { id },
        data: {
          status: 'error',
          statusCode: 'oauth_denied',
          oauthStateHash: null,
          oauthStateExpiresAt: null,
          authorizeUrl: null,
          ...sealedColumns('pending', null),
          ...sealedColumns('oauthCode', null),
          credentialRevision: { increment: 1 },
        },
      });
      return 'denied';
    }
    const keys = requireKeys(context);
    const sealed = encryptSecret(keys, mcpConnectionAad(ctx.organizationId, id, 'oauthCode'), body.code ?? '');
    await tx.mcpConnection.update({
      where: { id },
      data: { ...sealedColumns('oauthCode', sealed), oauthStateHash: null, oauthStateExpiresAt: null, authorizeUrl: null },
    });
    await enqueue(tx, context, ctx.organizationId, { kind: 'mcp_oauth_exchange', connectionId: id });
    return { connectionId: id };
  });
  if (outcome === 'denied') throw oauthCallbackInvalid();
  return outcome;
}
