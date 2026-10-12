import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  auditLogListResponseSchema,
  enqueueResponseSchema,
  errorResponseSchema,
  INTEGRATION_LIMITS,
  MCP_STATUS_DETAIL_TEXT,
  mcpConnectionDetailSchema,
  mcpConnectionListResponseSchema,
  mcpOauthCallbackResponseSchema,
  mcpToolDetailSchema,
} from '@aico/shared';
import { authed, CLIENT_HEADERS, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';
import {
  addBearerConnection,
  integrationJobs,
  markConnected,
  markDiscovered,
  openSealed,
  pendingState,
  seedBoard,
  seedItems,
  TEST_TOKEN,
} from '../../../test/integrations.ts';
import { connectionDetailSelect, connectionSelect, SECRET_COLUMNS } from './mappers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const base = '/api/v1/mcp-connections';
const CLIENT_SECRET = 'client-secret-VALUE-5e1d';
const AUTH_CODE = 'auth-code-VALUE-77aa';

const errorOf = (body: unknown) => errorResponseSchema.parse(body).error;
const reasonOf = (body: unknown) => (errorOf(body).details as { reason?: string } | undefined)?.reason;

function inject(session: TestSession, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: Record<string, unknown>) {
  return app.inject({ method, url, headers: authed(session.cookie), ...(payload ? { payload } : {}) });
}

async function addOauth(session: TestSession, extra: Record<string, unknown> = {}) {
  const response = await inject(session, 'POST', base, { name: `Linear ${randomUUID().slice(0, 8)}`, url: 'https://mcp.linear.app/mcp', authType: 'oauth', ...extra });
  expect(response.statusCode, response.body).toBe(201);
  return mcpConnectionDetailSchema.parse(response.json());
}

/** No secret value appears in anything a client, the audit log or the job queue can see (REQ-36, AC-43). */
async function expectNoSecrets(organizationId: string, ...texts: string[]) {
  const audit = JSON.stringify(await testPrisma.auditLog.findMany({ where: { organizationId } }));
  const jobs = JSON.stringify(await testPrisma.job.findMany({ where: { organizationId } }));
  const states = (await testPrisma.mcpConnection.findMany({ where: { organizationId }, select: { id: true, pendingCiphertext: true } }))
    .filter((row) => row.pendingCiphertext)
    .map((row) => row.id);
  const secrets = [TEST_TOKEN, CLIENT_SECRET, AUTH_CODE, ...(await Promise.all(states.map((id) => pendingState(organizationId, id))))];
  for (const surface of [audit, jobs, ...texts]) for (const secret of secrets) expect(surface).not.toContain(secret);
}

describe('MCP connections: create and read (REQ-3, REQ-36, AC-3)', () => {
  it('adds a bearer connection: sealed token, last four only, one tool sync, audited without the token', async () => {
    const owner = await signUp(app);
    const response = await inject(owner, 'POST', base, { name: 'ClickUp', url: 'HTTPS://MCP.ClickUp.com:443/mcp', authType: 'bearer', token: TEST_TOKEN });
    expect(response.statusCode).toBe(201);
    expect(response.body).not.toContain(TEST_TOKEN);
    const detail = mcpConnectionDetailSchema.parse(response.json());
    expect(detail).toMatchObject({
      name: 'ClickUp',
      url: 'https://mcp.clickup.com/mcp',
      host: 'mcp.clickup.com',
      authType: 'bearer',
      status: 'connecting',
      statusCode: null,
      statusDetail: null,
      hasSecret: true,
      secretLast4: TEST_TOKEN.slice(-4),
      boardProvider: 'none',
      toolCount: 0,
      boardCount: 0,
      tools: [],
      boards: [],
      authorizeUrl: null,
      createdBy: { id: owner.userId, name: 'Test Owner' },
    });
    const row = await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: detail.id } });
    expect(row.secretCiphertext).not.toBeNull();
    expect(Buffer.from(row.secretCiphertext!).toString('utf8')).not.toContain(TEST_TOKEN);
    expect(JSON.parse((await openSealed(owner.organizationId, detail.id, 'secret'))!)).toEqual({ bearer: TEST_TOKEN });
    const jobs = await integrationJobs(detail.id);
    expect(jobs.map((job) => [job.kind, job.payload])).toEqual([['mcp_sync_tools', { connectionId: detail.id }]]);
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: owner.organizationId, action: 'mcp_connection.created' } });
    expect(audit).toMatchObject({ targetType: 'mcp_connection', targetId: detail.id, actorUserId: owner.userId });
    expect(audit.metadata).toEqual({ connectionId: detail.id, name: 'ClickUp', host: 'mcp.clickup.com', authType: 'bearer' });

    const list = await inject(owner, 'GET', base);
    const parsed = mcpConnectionListResponseSchema.parse(list.json());
    expect(parsed.credentialsConfigured).toBe(true);
    expect(parsed.items.map((item) => item.id)).toEqual([detail.id]);
    for (const item of parsed.items) expect(JSON.stringify(item)).not.toContain(TEST_TOKEN);
    await expectNoSecrets(owner.organizationId, list.body, response.body);
  });

  it('stores no last four characters for a token shorter than 16 characters (S4)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner, { token: 'short_tok_123' });
    const detail = mcpConnectionDetailSchema.parse((await inject(owner, 'GET', `${base}/${created.id}`)).json());
    expect(detail).toMatchObject({ hasSecret: true, secretLast4: null });
    expect((await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: created.id } })).secretLast4).toBeNull();
  });

  it('never selects a sealed column on a read path', () => {
    for (const select of [connectionSelect, connectionDetailSelect]) {
      for (const column of SECRET_COLUMNS) expect(Object.keys(select)).not.toContain(column);
    }
  });

  it('lets an admin add one and gives viewers the host, never the full URL or owner-only fields (C-24, REQ-39)', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const created = await addBearerConnection(app, admin, { url: 'https://mcp.example.com/tenant/acme-42/mcp' });
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const list = mcpConnectionListResponseSchema.parse((await inject(viewer, 'GET', base)).json());
    // S4: the last four characters of the token are an Owner/Admin hint; a Viewer only learns that one exists.
    expect(list.items[0]).toMatchObject({ id: created.id, url: null, host: 'mcp.example.com', hasSecret: true, secretLast4: null });
    const detail = mcpConnectionDetailSchema.parse((await inject(viewer, 'GET', `${base}/${created.id}`)).json());
    expect(detail).toMatchObject({ url: null, host: 'mcp.example.com', createdBy: null, oauthClientId: null, oauthStartedBy: null, secretLast4: null });
    expect(mcpConnectionDetailSchema.parse((await inject(admin, 'GET', `${base}/${created.id}`)).json()).secretLast4).toBe(TEST_TOKEN.slice(-4));
    // The audit log shows viewers the action, not the host (a URL may identify a tenant).
    const entries = auditLogListResponseSchema.parse((await inject(viewer, 'GET', '/api/v1/audit-logs')).json()).items;
    const createdEntry = entries.find((entry) => entry.action === 'mcp_connection.created')!;
    expect(createdEntry.metadata).toEqual({ name: created.name, authType: 'bearer' });
  });

  it('refuses invalid URLs, a bearer without a token and an OAuth body with one (AC-4)', async () => {
    const owner = await signUp(app);
    for (const url of ['http://x.example', 'ftp://x.example', 'https://u:p@x.example', 'https://x.example/#a', 'javascript:alert(1)', `https://x.example/${'a'.repeat(2_000)}`]) {
      const response = await inject(owner, 'POST', base, { name: 'S', url, authType: 'bearer', token: TEST_TOKEN });
      expect(response.statusCode, url).toBe(400);
      expect(errorOf(response.json()).code).toBe('VALIDATION_FAILED');
    }
    expect((await inject(owner, 'POST', base, { name: 'S', url: 'https://x.example', authType: 'bearer' })).statusCode).toBe(400);
    expect((await inject(owner, 'POST', base, { name: 'S', url: 'https://x.example', authType: 'bearer', token: 'short' })).statusCode).toBe(400);
    expect((await inject(owner, 'POST', base, { name: 'S', url: 'https://x.example', authType: 'oauth', token: TEST_TOKEN })).statusCode).toBe(400);
    // CR-1: a client secret without its client id is refused, never silently dropped for a dynamic registration.
    const secretAlone = await inject(owner, 'POST', base, { name: 'S', url: 'https://x.example', authType: 'oauth', clientSecret: CLIENT_SECRET });
    expect(secretAlone.statusCode).toBe(400);
    expect(errorOf(secretAlone.json())).toMatchObject({ code: 'VALIDATION_FAILED' });
    expect(JSON.stringify(secretAlone.json())).toContain('clientId');
    expect((await inject(owner, 'POST', base, { name: ' ', url: 'https://x.example', authType: 'bearer', token: TEST_TOKEN })).statusCode).toBe(400);
    expect(await testPrisma.mcpConnection.count({ where: { organizationId: owner.organizationId } })).toBe(0);
  });

  it('caps an organization at 20 connections and keeps names unique, serialized by the organization lock (REQ-13, AC-19)', async () => {
    const owner = await signUp(app);
    const first = await addBearerConnection(app, owner, { name: 'Same' });
    const duplicate = await inject(owner, 'POST', base, { name: 'Same', url: 'https://x.example', authType: 'bearer', token: TEST_TOKEN });
    expect(duplicate.statusCode).toBe(409);
    expect(reasonOf(duplicate.json())).toBe('name_taken');
    // Two concurrent requests with one new name: one wins.
    const racing = await Promise.all([0, 1].map(() => inject(owner, 'POST', base, { name: 'Raced', url: 'https://x.example', authType: 'bearer', token: TEST_TOKEN })));
    expect(racing.map((r) => r.statusCode).sort()).toEqual([201, 409]);
    for (let i = 2; i < INTEGRATION_LIMITS.connectionsPerOrg; i += 1) await addBearerConnection(app, owner, { name: `Server ${i}` });
    const over = await inject(owner, 'POST', base, { name: 'One too many', url: 'https://x.example', authType: 'bearer', token: TEST_TOKEN });
    expect(over.statusCode).toBe(409);
    expect(errorOf(over.json()).details).toEqual({ reason: 'connection_limit', limit: 20 });
    expect(await testPrisma.mcpConnection.count({ where: { organizationId: owner.organizationId } })).toBe(20);
    expect(first.id).toBeDefined();
  });

  it('runs without a credential key outside production: 503 to add, and the list says so (REQ-41, AC-48)', async () => {
    const keyless = await createTestApp({ INTEGRATION_CREDENTIALS_KEY: '' });
    try {
      const owner = await signUp(keyless);
      const list = mcpConnectionListResponseSchema.parse((await keyless.inject({ method: 'GET', url: base, headers: authed(owner.cookie) })).json());
      expect(list).toEqual({ items: [], credentialsConfigured: false });
      for (const payload of [
        { name: 'S', url: 'https://x.example', authType: 'bearer', token: TEST_TOKEN },
        { name: 'S', url: 'https://x.example', authType: 'oauth' },
      ]) {
        const response = await keyless.inject({ method: 'POST', url: base, headers: authed(owner.cookie), payload });
        expect(response.statusCode).toBe(503);
        expect(errorOf(response.json())).toMatchObject({ code: 'SERVICE_UNAVAILABLE', details: { reason: 'credential_key_missing' } });
      }
      expect(await testPrisma.mcpConnection.count({ where: { organizationId: owner.organizationId } })).toBe(0);
    } finally {
      await keyless.close();
    }
  });

  it('serves tool summaries in the detail and one tool with its schema on its own route (C-30)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner);
    await markConnected(owner.organizationId, created.id);
    const detailResponse = await inject(owner, 'GET', `${base}/${created.id}`);
    expect(detailResponse.body).not.toContain('inputSchema');
    const detail = mcpConnectionDetailSchema.parse(detailResponse.json());
    expect(detail).toMatchObject({ status: 'connected', boardProvider: 'clickup', toolCount: 4, serverName: 'clickup-mcp' });
    expect(detail.tools.map((tool) => tool.name)).toEqual(['clickup_create_task', 'clickup_filter_tasks', 'clickup_get_task', 'clickup_get_workspace_hierarchy']);
    expect(detail.tools.every((tool) => (tool.description ?? '').length === INTEGRATION_LIMITS.toolDescriptionPreviewMax)).toBe(true);
    const toolId = detail.tools[0]!.id;
    const tool = mcpToolDetailSchema.parse((await inject(owner, 'GET', `${base}/${created.id}/tools/${toolId}`)).json());
    expect(tool.inputSchema).toEqual({ type: 'object', properties: { list_id: { type: 'string' } } });
    expect(tool.description!.length).toBeGreaterThan(INTEGRATION_LIMITS.toolDescriptionPreviewMax);
    expect(tool).toMatchObject({ readOnlyHint: false, destructiveHint: false });
    // A tool of this organization under another connection id is not found.
    const other = await addBearerConnection(app, owner);
    expect((await inject(owner, 'GET', `${base}/${other.id}/tools/${toolId}`)).statusCode).toBe(404);
    expect((await inject(owner, 'GET', `${base}/${created.id}/tools/${randomUUID()}`)).statusCode).toBe(404);
    expect((await inject(owner, 'GET', `${base}/not-a-uuid`)).statusCode).toBe(400);
  });

  it('shows the fixed sentence of an error code, never server text (REQ-6)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner);
    await testPrisma.mcpConnection.update({ where: { id: created.id }, data: { status: 'error', statusCode: 'auth_rejected' } });
    const detail = mcpConnectionDetailSchema.parse((await inject(owner, 'GET', `${base}/${created.id}`)).json());
    expect(detail).toMatchObject({ status: 'error', statusCode: 'auth_rejected', statusDetail: MCP_STATUS_DETAIL_TEXT.auth_rejected });
  });
});

describe('MCP connections: changes (REQ-8–12, AC-14–18, AC-50)', () => {
  it('replaces a bearer token: re-sealed, revision + 1, connecting, a tool sync, never echoed (AC-15)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner);
    await markConnected(owner.organizationId, created.id);
    await testPrisma.job.updateMany({ where: { payload: { path: ['connectionId'], equals: created.id } }, data: { status: 'done' } });
    const before = await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: created.id } });
    const newToken = 'pk_live_REPLACED_TOKEN_abcd_4321';
    const response = await inject(owner, 'PATCH', `${base}/${created.id}`, { token: newToken });
    expect(response.statusCode).toBe(200);
    expect(response.body).not.toContain(newToken);
    expect(mcpConnectionDetailSchema.parse(response.json())).toMatchObject({ status: 'connecting', secretLast4: '4321', hasSecret: true });
    const after = await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: created.id } });
    expect(Buffer.from(after.secretCiphertext!).equals(Buffer.from(before.secretCiphertext!))).toBe(false);
    expect(after.credentialRevision).toBe(before.credentialRevision + 1);
    expect(JSON.parse((await openSealed(owner.organizationId, created.id, 'secret'))!)).toEqual({ bearer: newToken });
    const queued = (await integrationJobs(created.id, 'mcp_sync_tools')).filter((job) => job.status === 'queued');
    expect(queued).toHaveLength(1);
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: owner.organizationId, action: 'mcp_connection.updated' } });
    expect(audit.metadata).toMatchObject({ connectionId: created.id, changes: ['token'] });
    expect(JSON.stringify(audit)).not.toContain(newToken);
  });

  it('refuses a token for an OAuth connection (400 not_bearer) and Sign in again for a bearer one (409 not_oauth)', async () => {
    const owner = await signUp(app);
    const oauth = await addOauth(owner);
    const token = await inject(owner, 'PATCH', `${base}/${oauth.id}`, { token: TEST_TOKEN });
    expect(token.statusCode).toBe(400);
    expect(reasonOf(token.json())).toBe('not_bearer');
    const bearer = await addBearerConnection(app, owner);
    const reauthorize = await inject(owner, 'POST', `${base}/${bearer.id}/reauthorize`);
    expect(reauthorize.statusCode).toBe(409);
    expect(reasonOf(reauthorize.json())).toBe('not_oauth');
  });

  it('renames (unique), and a request that changes nothing writes nothing', async () => {
    const owner = await signUp(app);
    const a = await addBearerConnection(app, owner, { name: 'Alpha' });
    await addBearerConnection(app, owner, { name: 'Beta' });
    const taken = await inject(owner, 'PATCH', `${base}/${a.id}`, { name: 'Beta' });
    expect(taken.statusCode).toBe(409);
    expect(reasonOf(taken.json())).toBe('name_taken');
    const renamed = await inject(owner, 'PATCH', `${base}/${a.id}`, { name: 'Gamma' });
    expect(mcpConnectionDetailSchema.parse(renamed.json()).name).toBe('Gamma');
    const audits = () => testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'mcp_connection.updated' } });
    expect(await audits()).toBe(1);
    expect((await inject(owner, 'PATCH', `${base}/${a.id}`, { name: 'Gamma', enabled: true })).statusCode).toBe(200);
    expect(await audits()).toBe(1);
    expect((await inject(owner, 'PATCH', `${base}/${a.id}`, {})).statusCode).toBe(400);
  });

  it('disables (test refused) and enables (connecting + tool sync) (REQ-10, AC-14)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner);
    await markConnected(owner.organizationId, created.id);
    await testPrisma.job.updateMany({ where: { payload: { path: ['connectionId'], equals: created.id } }, data: { status: 'done' } });
    const disabled = await inject(owner, 'PATCH', `${base}/${created.id}`, { enabled: false });
    expect(mcpConnectionDetailSchema.parse(disabled.json()).status).toBe('disabled');
    const test = await inject(owner, 'POST', `${base}/${created.id}/test`);
    expect(test.statusCode).toBe(409);
    expect(reasonOf(test.json())).toBe('connection_disabled');
    expect((await integrationJobs(created.id)).filter((job) => job.status === 'queued')).toHaveLength(0);
    const enabled = await inject(owner, 'PATCH', `${base}/${created.id}`, { enabled: true });
    expect(mcpConnectionDetailSchema.parse(enabled.json()).status).toBe('connecting');
    expect((await integrationJobs(created.id, 'mcp_sync_tools')).filter((job) => job.status === 'queued')).toHaveLength(1);
  });

  it('queues one tool sync per Test connection while one is pending (REQ-43, AC-50)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner);
    const first = enqueueResponseSchema.parse((await inject(owner, 'POST', `${base}/${created.id}/test`)).json());
    expect(first).toEqual({ enqueued: false });
    await testPrisma.job.updateMany({ where: { payload: { path: ['connectionId'], equals: created.id } }, data: { status: 'done' } });
    const second = await inject(owner, 'POST', `${base}/${created.id}/test`);
    expect(second.statusCode).toBe(202);
    expect(enqueueResponseSchema.parse(second.json())).toEqual({ enqueued: true });
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'mcp_connection.test_requested' } })).toBe(2);
  });

  it('overrides the board provider only to one whose tools are listed; a change drops old boards and queues discovery (REQ-11, AC-17)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner);
    const missing = await inject(owner, 'PATCH', `${base}/${created.id}`, { boardProvider: 'clickup' });
    expect(missing.statusCode).toBe(409);
    expect(reasonOf(missing.json())).toBe('provider_tools_missing');
    await markConnected(owner.organizationId, created.id, 'none');
    const unsupported = await inject(owner, 'PATCH', `${base}/${created.id}`, { boardProvider: 'linear' });
    expect(reasonOf(unsupported.json())).toBe('provider_tools_missing');

    const board = await seedBoard(owner.organizationId, created.id);
    await seedItems(owner.organizationId, board.id, [{}]);
    const changed = await inject(owner, 'PATCH', `${base}/${created.id}`, { boardProvider: 'clickup' });
    expect(changed.statusCode).toBe(200);
    expect(mcpConnectionDetailSchema.parse(changed.json())).toMatchObject({ boardProvider: 'clickup', boardProviderSetByAdmin: true, boards: [] });
    expect(await testPrisma.externalItem.count({ where: { boardId: board.id } })).toBe(0);
    const discovery = await integrationJobs(created.id, 'board_sync');
    expect(discovery.map((job) => job.payload)).toEqual([{ connectionId: created.id, boardId: null }]);
    const none = await inject(owner, 'PATCH', `${base}/${created.id}`, { boardProvider: 'none' });
    expect(mcpConnectionDetailSchema.parse(none.json())).toMatchObject({ boardProvider: 'none', boardProviderSetByAdmin: true });
  });

  it('deletes a connection with its tools, boards and items (REQ-12)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner);
    await markConnected(owner.organizationId, created.id);
    const board = await seedBoard(owner.organizationId, created.id);
    await seedItems(owner.organizationId, board.id, [{}, {}]);
    const response = await inject(owner, 'DELETE', `${base}/${created.id}`);
    expect(response.statusCode).toBe(204);
    expect(await testPrisma.mcpConnection.count({ where: { id: created.id } })).toBe(0);
    expect(await testPrisma.mcpTool.count({ where: { connectionId: created.id } })).toBe(0);
    expect(await testPrisma.externalBoard.count({ where: { connectionId: created.id } })).toBe(0);
    expect(await testPrisma.externalItem.count({ where: { boardId: board.id } })).toBe(0);
    expect((await inject(owner, 'GET', `${base}/${created.id}`)).statusCode).toBe(404);
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { organizationId: owner.organizationId, action: 'mcp_connection.deleted' } });
    expect(audit.metadata).toMatchObject({ connectionId: created.id, name: created.name, provider: 'clickup' });
  });

  it('forbids every mutation for viewers and lets them read (REQ-39, AC-46)', async () => {
    const owner = await signUp(app);
    const created = await addBearerConnection(app, owner);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const attempts = [
      ['POST', base, { name: 'V', url: 'https://x.example', authType: 'bearer', token: TEST_TOKEN }],
      ['PATCH', `${base}/${created.id}`, { name: 'V' }],
      ['POST', `${base}/${created.id}/test`, undefined],
      ['POST', `${base}/${created.id}/reauthorize`, undefined],
      ['DELETE', `${base}/${created.id}`, undefined],
      ['POST', `${base}/oauth/callback`, { state: 'x', code: 'y' }],
    ] as const;
    for (const [method, url, payload] of attempts) {
      const response = await inject(viewer, method, url, payload);
      expect(response.statusCode, `${method} ${url}`).toBe(403);
    }
    expect((await inject(viewer, 'GET', base)).statusCode).toBe(200);
    expect((await inject(viewer, 'GET', `${base}/${created.id}`)).statusCode).toBe(200);
    expect(await testPrisma.mcpConnection.count({ where: { organizationId: owner.organizationId } })).toBe(1);
  });
});

describe('MCP OAuth sign-in (REQ-4, REQ-5, Review Focus 2, AC-5–9)', () => {
  it('creates a pending sign-in: no link yet, discovery queued, the state only sealed and hashed', async () => {
    const owner = await signUp(app);
    const response = await inject(owner, 'POST', base, { name: 'Linear', url: 'https://mcp.linear.app/mcp', authType: 'oauth', clientId: 'pre-registered', clientSecret: CLIENT_SECRET });
    expect(response.statusCode).toBe(201);
    const detail = mcpConnectionDetailSchema.parse(response.json());
    expect(detail).toMatchObject({ status: 'pending_auth', authorizeUrl: null, hasSecret: false, secretLast4: null, oauthClientId: 'pre-registered', oauthStartedBy: { id: owner.userId } });
    expect(detail.oauthStateExpiresAt).not.toBeNull();
    const pending = JSON.parse((await openSealed(owner.organizationId, detail.id, 'pending'))!) as { state: string; clientSecret: string };
    expect(pending.clientSecret).toBe(CLIENT_SECRET);
    expect(pending.state).toMatch(/^[A-Za-z0-9_-]{43}$/);
    const row = await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: detail.id } });
    expect(row.oauthStateHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.oauthStartedById).toBe(owner.userId);
    expect(row.oauthStateExpiresAt!.getTime() - Date.now()).toBeGreaterThan(9 * 60_000);
    expect((await integrationJobs(detail.id)).map((job) => job.kind)).toEqual(['mcp_oauth_discover']);
    await expectNoSecrets(owner.organizationId, response.body);
  });

  it('shows the sign-in link and its expiry only to the admin who started it, while unexpired (C-33, AC-5)', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const created = await addOauth(owner);
    await markDiscovered(created.id, await pendingState(owner.organizationId, created.id));
    const read = async (session: TestSession) => mcpConnectionDetailSchema.parse((await inject(session, 'GET', `${base}/${created.id}`)).json());
    const mine = await read(owner);
    expect(mine.authorizeUrl).toMatch(/^https:\/\/auth\.example\.com\/authorize\?/);
    expect(mine.oauthStateExpiresAt).not.toBeNull();
    const theirs = await read(admin);
    expect(theirs).toMatchObject({ authorizeUrl: null, oauthStateExpiresAt: null, oauthStartedBy: { id: owner.userId, name: 'Test Owner' }, oauthClientId: 'registered-client' });
    expect(await read(viewer)).toMatchObject({ authorizeUrl: null, oauthStateExpiresAt: null, oauthStartedBy: null, oauthClientId: null });
    const list = (await inject(admin, 'GET', base)).body;
    expect(list).not.toContain('auth.example.com');
    await testPrisma.mcpConnection.update({ where: { id: created.id }, data: { oauthStateExpiresAt: new Date(Date.now() - 1_000) } });
    const expired = await read(owner);
    expect(expired.authorizeUrl).toBeNull();
    expect(expired.oauthStateExpiresAt).not.toBeNull();
  });

  it('completes a callback once, for the admin who started it: code sealed, state cleared, exchange queued (AC-6)', async () => {
    const owner = await signUp(app);
    const created = await addOauth(owner);
    const state = await pendingState(owner.organizationId, created.id);
    await markDiscovered(created.id, state);
    const response = await inject(owner, 'POST', `${base}/oauth/callback`, { state, code: AUTH_CODE });
    expect(response.statusCode).toBe(200);
    expect(mcpOauthCallbackResponseSchema.parse(response.json())).toEqual({ connectionId: created.id });
    const row = await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: created.id } });
    expect(row).toMatchObject({ oauthStateHash: null, oauthStateExpiresAt: null, authorizeUrl: null, status: 'pending_auth' });
    expect(await openSealed(owner.organizationId, created.id, 'oauthCode')).toBe(AUTH_CODE);
    expect((await integrationJobs(created.id)).map((job) => job.kind)).toEqual(['mcp_oauth_discover', 'mcp_oauth_exchange']);

    const replay = await inject(owner, 'POST', `${base}/oauth/callback`, { state, code: AUTH_CODE });
    expect(replay.statusCode).toBe(400);
    expect(errorOf(replay.json())).toMatchObject({ code: 'BAD_REQUEST', details: { reason: 'oauth_callback_invalid' } });
    expect(await integrationJobs(created.id, 'mcp_oauth_exchange')).toHaveLength(1);
    await expectNoSecrets(owner.organizationId, response.body, replay.body);
  });

  it('refuses an expired, foreign, unknown or undiscovered state with one generic answer, and queues nothing (AC-7)', async () => {
    const owner = await signUp(app);
    const otherAdmin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const outsider = await signUp(app, { organizationName: 'Other' });
    const created = await addOauth(owner);
    const state = await pendingState(owner.organizationId, created.id);
    const callback = (session: TestSession, body: Record<string, unknown>) => inject(session, 'POST', `${base}/oauth/callback`, body);
    const bodies: string[] = [];

    // Before discovery set the link: not usable yet.
    const early = await callback(owner, { state, code: AUTH_CODE });
    bodies.push(early.body);
    await markDiscovered(created.id, state);
    for (const response of [
      await callback(otherAdmin, { state, code: AUTH_CODE }),
      await callback(outsider, { state, code: AUTH_CODE }),
      await callback(owner, { state: `${state}x`, code: AUTH_CODE }),
    ]) bodies.push(response.body);
    await testPrisma.mcpConnection.update({ where: { id: created.id }, data: { oauthStateExpiresAt: new Date(Date.now() - 1_000) } });
    bodies.push((await callback(owner, { state, code: AUTH_CODE })).body);

    expect(new Set(bodies).size).toBe(1);
    expect(errorOf(JSON.parse(bodies[0]!))).toMatchObject({ code: 'BAD_REQUEST', details: { reason: 'oauth_callback_invalid' } });
    expect(await integrationJobs(created.id, 'mcp_oauth_exchange')).toHaveLength(0);
    expect(await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: created.id }, select: { oauthCodeCiphertext: true } })).toEqual({ oauthCodeCiphertext: null });
    // Malformed bodies are validation errors; a missing client header is refused by CSRF protection.
    expect((await callback(owner, { state })).statusCode).toBe(400);
    expect((await callback(owner, { state, code: 'a', error: 'b' })).statusCode).toBe(400);
    const noHeader = await app.inject({ method: 'POST', url: `${base}/oauth/callback`, headers: { cookie: owner.cookie }, payload: { state, code: AUTH_CODE } });
    expect(noHeader.statusCode).toBe(403);
    expect(CLIENT_HEADERS).toBeDefined();
  });

  it('ends sign-in on a provider error with a valid state: error/oauth_denied, state cleared (AC-9)', async () => {
    const owner = await signUp(app);
    const created = await addOauth(owner);
    const state = await pendingState(owner.organizationId, created.id);
    await markDiscovered(created.id, state);
    const response = await inject(owner, 'POST', `${base}/oauth/callback`, { state, error: 'access_denied' });
    expect(response.statusCode).toBe(400);
    expect(reasonOf(response.json())).toBe('oauth_callback_invalid');
    const row = await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: created.id } });
    expect(row).toMatchObject({ status: 'error', statusCode: 'oauth_denied', oauthStateHash: null, authorizeUrl: null, pendingCiphertext: null });
    expect(await integrationJobs(created.id, 'mcp_oauth_exchange')).toHaveLength(0);
  });

  it('signs in again with a new state, keeping a pre-registered client secret (REQ-9)', async () => {
    const owner = await signUp(app);
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    const created = await addOauth(owner, { clientId: 'pre', clientSecret: CLIENT_SECRET });
    const oldState = await pendingState(owner.organizationId, created.id);
    await markDiscovered(created.id, oldState);
    await testPrisma.job.updateMany({ where: { payload: { path: ['connectionId'], equals: created.id } }, data: { status: 'done' } });
    const response = await inject(admin, 'POST', `${base}/${created.id}/reauthorize`);
    expect(response.statusCode).toBe(202);
    expect(enqueueResponseSchema.parse(response.json())).toEqual({ enqueued: true });
    const pending = JSON.parse((await openSealed(owner.organizationId, created.id, 'pending'))!) as { state: string; clientSecret?: string };
    expect(pending.state).not.toBe(oldState);
    expect(pending.clientSecret).toBe(CLIENT_SECRET);
    const row = await testPrisma.mcpConnection.findUniqueOrThrow({ where: { id: created.id } });
    expect(row).toMatchObject({ status: 'pending_auth', authorizeUrl: null, oauthStartedById: admin.userId, credentialRevision: 1 });
    // The old state no longer works.
    expect((await inject(owner, 'POST', `${base}/oauth/callback`, { state: oldState, code: AUTH_CODE })).statusCode).toBe(400);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'mcp_connection.reauthorize_requested' } })).toBe(1);
    await expectNoSecrets(owner.organizationId, response.body);
  });
});
