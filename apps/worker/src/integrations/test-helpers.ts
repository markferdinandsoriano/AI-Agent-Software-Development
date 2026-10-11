import { createHash, randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { testCredentialKeys } from '@aico/credentials/testing';
import { createPrismaClient, type PrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import type { LookupFn } from '@aico/mcp-client';
import { createLogger } from '@aico/observability';
import { enqueueIntegrationJob, type IntegrationJob } from '@aico/orchestration';
import { createOrganization, uniqueQueue } from '@aico/orchestration/testing';
import { createBoardAdapterRegistry } from '../boards/registry.ts';
import type { IntegrationsContext } from './context.ts';
import { IntegrationsLane } from './lane.ts';
import { seal, sealedColumns } from './secrets.ts';

/** Test-only builders for the integrations lane: rows written the way the API writes them. */

export const REDIRECT_URI = 'http://localhost:3100/mcp/oauth/callback';
export const keys = testCredentialKeys();

export function testPrisma(): PrismaClient {
  return createPrismaClient(TEST_DATABASE_URL);
}

/** A logger whose lines are kept (as parsed objects) for secret-absence assertions. */
export function capturingLogger() {
  const lines: string[] = [];
  const destination = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      lines.push(chunk.toString());
      callback();
    },
  });
  return { logger: createLogger({ name: 'integrations-test', level: 'debug', destination }), lines };
}

export function testContext(prisma: PrismaClient, overrides: Partial<IntegrationsContext> = {}): IntegrationsContext & { lines: string[] } {
  const { logger, lines } = capturingLogger();
  return {
    prisma,
    keys,
    logger,
    queue: uniqueQueue('integrations'),
    allowLoopback: true,
    redirectUri: REDIRECT_URI,
    registry: createBoardAdapterRegistry(),
    session: { connectTimeoutMs: 5_000, callTimeoutMs: 5_000 },
    lines,
    ...overrides,
  };
}

export function testLane(context: IntegrationsContext, options: { deadlineMs?: number; leaseMs?: number; heartbeatMs?: number } = {}): IntegrationsLane {
  return new IntegrationsLane({ context, workerId: 'test-integrations', concurrency: 2, pollIntervalMs: 50, ...options });
}

export async function createOrg(prisma: PrismaClient) {
  return createOrganization(prisma);
}

export async function enqueue(prisma: PrismaClient, ctx: IntegrationsContext, organizationId: string, job: IntegrationJob) {
  return prisma.$transaction((tx) => enqueueIntegrationJob(tx, { organizationId, job, queue: ctx.queue }));
}

/** A bearer connection as POST /mcp-connections stores it (status connecting), with its tool sync queued. */
export async function createBearerConnection(
  prisma: PrismaClient,
  ctx: IntegrationsContext,
  org: { organizationId: string; userId: string },
  input: { url: string; token: string; name?: string; boardProvider?: 'none' | 'clickup'; setByAdmin?: boolean; status?: 'connecting' | 'disabled' | 'connected' },
) {
  const conn = await prisma.mcpConnection.create({
    data: {
      organizationId: org.organizationId,
      name: input.name ?? `Server ${randomBytes(4).toString('hex')}`,
      url: input.url,
      authType: 'bearer',
      status: input.status ?? 'connecting',
      createdById: org.userId,
      boardProvider: input.boardProvider ?? 'none',
      boardProviderSetByAdmin: input.setByAdmin ?? false,
      secretLast4: input.token.slice(-4),
    },
  });
  await prisma.mcpConnection.update({ where: { id: conn.id }, data: sealedColumns('secret', seal(keys, conn, 'secret', JSON.stringify({ bearer: input.token }))) });
  const { jobId } = await enqueue(prisma, ctx, org.organizationId, { kind: 'mcp_sync_tools', connectionId: conn.id });
  return { ...conn, jobId };
}

/** An OAuth connection as POST /mcp-connections stores it (pending_auth, state sealed), with its discovery queued. */
export async function createOAuthConnection(
  prisma: PrismaClient,
  ctx: IntegrationsContext,
  org: { organizationId: string; userId: string },
  input: { url: string; clientId?: string; clientSecret?: string },
) {
  const state = randomBytes(32).toString('base64url');
  const conn = await prisma.mcpConnection.create({
    data: {
      organizationId: org.organizationId,
      name: `OAuth ${randomBytes(4).toString('hex')}`,
      url: input.url,
      authType: 'oauth',
      status: 'pending_auth',
      createdById: org.userId,
      oauthClientId: input.clientId ?? null,
      oauthStateHash: createHash('sha256').update(state).digest('hex'),
      oauthStateExpiresAt: new Date(Date.now() + 10 * 60_000),
      oauthStartedById: org.userId,
    },
  });
  const pending = JSON.stringify(input.clientSecret ? { state, clientSecret: input.clientSecret } : { state });
  await prisma.mcpConnection.update({ where: { id: conn.id }, data: sealedColumns('pending', seal(keys, conn, 'pending', pending)) });
  const { jobId } = await enqueue(prisma, ctx, org.organizationId, { kind: 'mcp_oauth_discover', connectionId: conn.id });
  return { ...conn, state, jobId };
}

/** What the API's callback does with a code: seal it, drop the state and link, queue the exchange. */
export async function simulateCallback(prisma: PrismaClient, ctx: IntegrationsContext, conn: { id: string; organizationId: string }, code: string) {
  await prisma.mcpConnection.update({
    where: { id: conn.id },
    data: { ...sealedColumns('oauthCode', seal(keys, conn, 'oauthCode', code)), oauthStateHash: null, oauthStateExpiresAt: null, authorizeUrl: null },
  });
  return enqueue(prisma, ctx, conn.organizationId, { kind: 'mcp_oauth_exchange', connectionId: conn.id });
}

/** A lookup that answers every name with `address` and counts the names asked. */
export function fixedLookup(address: string, family: 4 | 6 = 4): LookupFn & { names: string[] } {
  const names: string[] = [];
  const fn: LookupFn = async (host) => {
    names.push(host);
    return [{ address, family }];
  };
  return Object.assign(fn, { names });
}
