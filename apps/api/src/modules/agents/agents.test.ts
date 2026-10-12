import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentConfigVersionSchema,
  agentListResponseSchema,
  agentSchema,
  configVersionListResponseSchema,
  departmentListResponseSchema,
  errorResponseSchema,
} from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const config = {
  provider: 'anthropic',
  model: 'claude-sonnet-5-5',
  systemInstructions: 'Lead the company.',
  capabilities: ['planning', 'reporting'],
  maxTokensPerRun: 200_000,
  dailyCostLimitUsd: '10',
};

async function departmentId(session: TestSession, name: string): Promise<string> {
  const response = await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(session.cookie) });
  return departmentListResponseSchema.parse(response.json()).items.find((d) => d.name === name)!.id;
}

async function createAgent(session: TestSession, overrides: Record<string, unknown> = {}) {
  return app.inject({
    method: 'POST',
    url: '/api/v1/agents',
    headers: authed(session.cookie),
    payload: {
      name: 'Ada',
      role: 'BUSINESS_ANALYST',
      departmentId: await departmentId(session, 'Business Analysis'),
      config,
      ...overrides,
    },
  });
}

function newVersion(session: TestSession, agentId: string, payload: Record<string, unknown>) {
  return app.inject({
    method: 'POST',
    url: `/api/v1/agents/${agentId}/config-versions`,
    headers: authed(session.cookie),
    payload,
  });
}

describe('agents', () => {
  it('stores skill links on the config version and versions changes to them', async () => {
    const owner = await signUp(app);
    const skill = 'https://github.com/anthropics/skills/tree/main/skills/pdf';
    const created = agentSchema.parse((await createAgent(owner, { config: { ...config, skills: [skill] } })).json());
    expect(created.currentConfig.skills).toEqual([skill]);

    const response = await newVersion(owner, created.id, { ...config, skills: [skill, 'https://example.com/writing'] });
    expect(response.statusCode).toBe(201);
    const version = agentConfigVersionSchema.parse(response.json());
    expect(version).toMatchObject({ version: 2, skills: [skill, 'https://example.com/writing'] });
  });

  it('keeps the previous version\'s skills when a new version omits them, and clears them only on skills: [] (API-1)', async () => {
    const owner = await signUp(app);
    const skill = 'https://github.com/anthropics/skills/tree/main/skills/pdf';
    const created = agentSchema.parse((await createAgent(owner, { config: { ...config, skills: [skill] } })).json());

    const omitted = await newVersion(owner, created.id, { ...config, systemInstructions: 'Lead the company well.' });
    expect(omitted.statusCode).toBe(201);
    expect(agentConfigVersionSchema.parse(omitted.json())).toMatchObject({ version: 2, skills: [skill], systemInstructions: 'Lead the company well.' });

    const cleared = await newVersion(owner, created.id, { ...config, skills: [] });
    expect(cleared.statusCode).toBe(201);
    expect(agentConfigVersionSchema.parse(cleared.json())).toMatchObject({ version: 3, skills: [] });

    // Omitted again: the previous version now has none, so neither does the new one.
    const afterClear = await newVersion(owner, created.id, config);
    expect(agentConfigVersionSchema.parse(afterClear.json())).toMatchObject({ version: 4, skills: [] });

    const stored = await testPrisma.agentConfigVersion.findMany({ where: { agentId: created.id }, orderBy: { version: 'asc' } });
    expect(stored.map((v) => v.skills)).toEqual([[skill], [skill], [], []]);
    const audit = await testPrisma.auditLog.findFirstOrThrow({ where: { action: 'agent.config_version_created', targetId: stored[1]!.id } });
    expect(audit.metadata).toMatchObject({ agentId: created.id, version: 2 });
  });

  it('defaults skills to an empty list when omitted', async () => {
    const owner = await signUp(app);
    const created = agentSchema.parse((await createAgent(owner)).json());
    expect(created.currentConfig.skills).toEqual([]);
  });

  it('rejects non-https skill links with the item path', async () => {
    const owner = await signUp(app);
    const response = await createAgent(owner, {
      config: { ...config, skills: ['https://example.com/ok', 'http://example.com/no'] },
    });
    expect(response.statusCode).toBe(400);
    expect(JSON.stringify(errorResponseSchema.parse(response.json()).error.details)).toContain('skills');
  });

  it('registers an agent with configuration version 1', async () => {
    const owner = await signUp(app);
    const response = await createAgent(owner);
    expect(response.statusCode).toBe(201);
    const agent = agentSchema.parse(response.json());
    expect(agent).toMatchObject({ name: 'Ada', role: 'BUSINESS_ANALYST', enabled: true });
    expect(agent.department.name).toBe('Business Analysis');
    expect(agent.currentConfig).toMatchObject({ version: 1, model: 'claude-sonnet-5-5', provider: 'anthropic' });
    // Phase 7 (REQ-1, AC-2): the removed dollar limit in the request is stripped, never stored or returned.
    expect(agent.currentConfig).not.toHaveProperty('dailyCostLimitUsd');
    expect(response.json().currentConfig).not.toHaveProperty('dailyCostLimitUsd');
    expect(
      await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'agent.created' } }),
    ).toBe(1);
  });

  it('registers an agent on a Codex model (Phase 7, REQ-14, AC-12)', async () => {
    const owner = await signUp(app);
    const response = await createAgent(owner, { config: { ...config, provider: 'openai', model: 'gpt-5.6-terra' } });
    expect(response.statusCode).toBe(201);
    expect(agentSchema.parse(response.json()).currentConfig).toMatchObject({ provider: 'openai', model: 'gpt-5.6-terra' });
    const mismatch = await createAgent(owner, { name: 'Bad', config: { ...config, provider: 'anthropic', model: 'gpt-5.6-terra' } });
    expect(mismatch.statusCode).toBe(400);
    expect(JSON.stringify(errorResponseSchema.parse(mismatch.json()).error.details)).toContain('Unknown model for provider');
  });

  it('refuses Codex for FRONTEND, BACKEND and SECURITY with 422 PROVIDER_ROLE_UNSUPPORTED, on create and on a new version (UX Q-1)', async () => {
    const owner = await signUp(app);
    const codex = { ...config, provider: 'openai', model: 'gpt-5.6-terra' };
    for (const role of ['FRONTEND', 'BACKEND', 'SECURITY'] as const) {
      const refused = await createAgent(owner, { name: role, role, departmentId: await departmentId(owner, 'Engineering'), config: codex });
      expect(refused.statusCode).toBe(422);
      expect(errorResponseSchema.parse(refused.json()).error).toMatchObject({ code: 'PROVIDER_ROLE_UNSUPPORTED', details: { provider: 'openai', role } });
    }
    // QA on Codex is allowed (it writes test plans).
    expect((await createAgent(owner, { name: 'QA', role: 'QA', departmentId: await departmentId(owner, 'Engineering'), config: codex })).statusCode).toBe(201);
    const backend = agentSchema.parse(
      (await createAgent(owner, { name: 'Be', role: 'BACKEND', departmentId: await departmentId(owner, 'Engineering') })).json(),
    );
    const version = await app.inject({ method: 'POST', url: `/api/v1/agents/${backend.id}/config-versions`, headers: authed(owner.cookie), payload: codex });
    expect(version.statusCode).toBe(422);
    expect(errorResponseSchema.parse(version.json()).error.code).toBe('PROVIDER_ROLE_UNSUPPORTED');
    expect(await testPrisma.agentConfigVersion.count({ where: { agentId: backend.id } })).toBe(1);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'agent.config_version_created', targetId: backend.id } })).toBe(0);
  });

  it('allows only one CEO per organization', async () => {
    const owner = await signUp(app);
    const executive = await departmentId(owner, 'Executive Office');
    expect((await createAgent(owner, { role: 'CEO', name: 'Chief', departmentId: executive })).statusCode).toBe(201);
    const second = await createAgent(owner, { role: 'CEO', name: 'Chief 2', departmentId: executive });
    expect(second.statusCode).toBe(409);
    expect((await createAgent(owner, { name: 'Analyst 2' })).statusCode).toBe(201);
  });

  it('rejects unknown models', async () => {
    const owner = await signUp(app);
    expect((await createAgent(owner, { config: { ...config, model: 'gpt-5' } })).statusCode).toBe(400);
  });

  it('rejects a department from another organization with 404', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const foreign = await departmentId(stranger, 'Business Analysis');
    expect((await createAgent(owner, { departmentId: foreign })).statusCode).toBe(404);
  });

  it('creates a new version on edit and leaves earlier versions unchanged', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const v1Before = await testPrisma.agentConfigVersion.findUniqueOrThrow({ where: { id: agent.currentConfig.id } });

    const response = await newVersion(owner, agent.id, { ...config, model: 'claude-opus-5-5' });
    expect(response.statusCode).toBe(201);
    expect(agentConfigVersionSchema.parse(response.json())).toMatchObject({ version: 2, model: 'claude-opus-5-5' });

    const reloaded = agentSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) })).json(),
    );
    expect(reloaded.currentConfig.version).toBe(2);
    const v1After = await testPrisma.agentConfigVersion.findUniqueOrThrow({ where: { id: agent.currentConfig.id } });
    expect(v1After).toEqual(v1Before);

    const versions = configVersionListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/agents/${agent.id}/config-versions`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    expect(versions.items.map((v) => v.version)).toEqual([2, 1]);
  });

  it('assigns distinct version numbers to concurrent edits', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const responses = await Promise.all(
      Array.from({ length: 5 }, (_, i) => newVersion(owner, agent.id, { ...config, systemInstructions: `Edit ${i}` })),
    );
    expect(responses.map((r) => r.statusCode)).toEqual([201, 201, 201, 201, 201]);
    const numbers = responses.map((r) => agentConfigVersionSchema.parse(r.json()).version).sort((a, b) => a - b);
    expect(numbers).toEqual([2, 3, 4, 5, 6]);
  });

  it('updates name, department and enabled flag', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const product = await departmentId(owner, 'Product Management');
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/agents/${agent.id}`,
      headers: authed(owner.cookie),
      payload: { name: 'Ada L.', departmentId: product, enabled: false },
    });
    expect(response.statusCode).toBe(200);
    expect(agentSchema.parse(response.json())).toMatchObject({
      name: 'Ada L.',
      enabled: false,
      department: { id: product, name: 'Product Management' },
    });
  });

  it('lists agents with department filter and cursor pagination', async () => {
    const owner = await signUp(app);
    for (const name of ['A1', 'A2', 'A3']) await createAgent(owner, { name });
    const firstPage = agentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/agents?limit=2', headers: authed(owner.cookie) })).json(),
    );
    expect(firstPage.items.map((a) => a.name)).toEqual(['A1', 'A2']);
    expect(firstPage.nextCursor).not.toBeNull();
    const secondPage = agentListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/agents?limit=2&cursor=${firstPage.nextCursor}`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    expect(secondPage).toMatchObject({ nextCursor: null });
    expect(secondPage.items.map((a) => a.name)).toEqual(['A3']);

    const executive = await departmentId(owner, 'Executive Office');
    const filtered = agentListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/agents?departmentId=${executive}`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    expect(filtered.items).toEqual([]);

    const analysis = await departmentId(owner, 'Business Analysis');
    const positive = agentListResponseSchema.parse(
      (
        await app.inject({
          method: 'GET',
          url: `/api/v1/agents?departmentId=${analysis}`,
          headers: authed(owner.cookie),
        })
      ).json(),
    );
    expect(positive.items.map((a) => a.name)).toEqual(['A1', 'A2', 'A3']);
  });

  it('archives an agent instead of deleting it, keeping its versions (idempotent)', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const archive = () =>
      app.inject({ method: 'DELETE', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) });
    expect((await archive()).statusCode).toBe(204);

    const list = agentListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/agents', headers: authed(owner.cookie) })).json(),
    );
    expect(list.items.map((a) => a.id)).not.toContain(agent.id);
    const detail = await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) });
    expect(detail.statusCode).toBe(200);
    expect(agentSchema.parse(detail.json()).archivedAt).not.toBeNull();
    expect(await testPrisma.agentConfigVersion.count({ where: { agentId: agent.id } })).toBe(1);

    expect((await archive()).statusCode).toBe(204);
    expect(
      await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'agent.archived' } }),
    ).toBe(1);
  });

  it('refuses edits and new config versions on an archived agent', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    await app.inject({ method: 'DELETE', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) });
    const patch = await app.inject({
      method: 'PATCH',
      url: `/api/v1/agents/${agent.id}`,
      headers: authed(owner.cookie),
      payload: { name: 'Renamed' },
    });
    expect(patch.statusCode).toBe(409);
    expect(errorResponseSchema.parse(patch.json()).error.code).toBe('CONFLICT');
    expect((await newVersion(owner, agent.id, config)).statusCode).toBe(409);
    expect(await testPrisma.agentConfigVersion.count({ where: { agentId: agent.id } })).toBe(1);
  });

  it('lets a new CEO be registered once the old one is archived', async () => {
    const owner = await signUp(app);
    const executive = await departmentId(owner, 'Executive Office');
    const first = agentSchema.parse(
      (await createAgent(owner, { role: 'CEO', name: 'Chief', departmentId: executive })).json(),
    );
    await app.inject({ method: 'DELETE', url: `/api/v1/agents/${first.id}`, headers: authed(owner.cookie) });
    expect((await createAgent(owner, { role: 'CEO', name: 'Chief 2', departmentId: executive })).statusCode).toBe(201);
  });

  it('clears a tokens-per-run suspension when an admin re-enables the agent', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    await testPrisma.agent.update({
      where: { id: agent.id },
      data: { enabled: false, suspendedAt: new Date(), suspendedReason: 'max_tokens_per_run' },
    });
    const suspended = agentSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) })).json(),
    );
    expect(suspended).toMatchObject({ enabled: false, suspendedReason: 'max_tokens_per_run' });

    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/agents/${agent.id}`,
      headers: authed(owner.cookie),
      payload: { enabled: true },
    });
    expect(response.statusCode).toBe(200);
    expect(agentSchema.parse(response.json())).toMatchObject({ enabled: true, suspendedAt: null, suspendedReason: null });
    const row = await testPrisma.auditLog.findFirstOrThrow({
      where: { organizationId: owner.organizationId, action: 'agent.updated', targetId: agent.id },
    });
    expect(row.metadata).toMatchObject({ changedFields: ['enabled', 'suspended'], enabled: true });
  });

  it('lets viewers read but not write', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const headers = authed(viewer.cookie);
    expect((await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers })).statusCode).toBe(200);
    expect((await createAgent(viewer)).statusCode).toBe(403);
    expect(
      (await app.inject({ method: 'PATCH', url: `/api/v1/agents/${agent.id}`, headers, payload: { enabled: false } }))
        .statusCode,
    ).toBe(403);
    expect((await newVersion(viewer, agent.id, config)).statusCode).toBe(403);
    const deleted = await app.inject({ method: 'DELETE', url: `/api/v1/agents/${agent.id}`, headers });
    expect(errorResponseSchema.parse(deleted.json()).error.code).toBe('FORBIDDEN');
  });

  it('hides other organizations’ agents behind 404', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const headers = authed(stranger.cookie);
    for (const request of [
      { method: 'GET' as const, url: `/api/v1/agents/${agent.id}` },
      { method: 'GET' as const, url: `/api/v1/agents/${agent.id}/config-versions` },
      { method: 'PATCH' as const, url: `/api/v1/agents/${agent.id}`, payload: { enabled: false } },
      { method: 'POST' as const, url: `/api/v1/agents/${agent.id}/config-versions`, payload: config },
      { method: 'DELETE' as const, url: `/api/v1/agents/${agent.id}` },
    ]) {
      expect((await app.inject({ ...request, headers })).statusCode, `${request.method} ${request.url}`).toBe(404);
    }
  });

  it('blocks deleting a department that holds an agent created through the API', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const response = await app.inject({
      method: 'DELETE',
      url: `/api/v1/departments/${agent.department.id}`,
      headers: authed(owner.cookie),
    });
    expect(response.statusCode).toBe(409);
    expect(errorResponseSchema.parse(response.json()).error.details).toMatchObject({ agentCount: 1 });
  });

  it('never returns 500 when an agent moves into a department being deleted', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const parent = await departmentId(owner, 'Engineering');
    for (let round = 0; round < 10; round++) {
      const created = await app.inject({
        method: 'POST',
        url: '/api/v1/departments',
        headers: authed(owner.cookie),
        payload: { name: `Race ${round}`, parentDepartmentId: parent },
      });
      expect(created.statusCode).toBe(201);
      const leaf = (created.json() as { id: string }).id;
      const [removal, move] = await Promise.all([
        app.inject({ method: 'DELETE', url: `/api/v1/departments/${leaf}`, headers: authed(owner.cookie) }),
        app.inject({
          method: 'PATCH',
          url: `/api/v1/agents/${agent.id}`,
          headers: authed(owner.cookie),
          payload: { departmentId: leaf },
        }),
      ]);
      expect([204, 409]).toContain(removal.statusCode);
      expect([200, 404]).toContain(move.statusCode);
      expect(removal.statusCode === 204 && move.statusCode === 200).toBe(false);
      const reloaded = agentSchema.parse(
        (await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) })).json(),
      );
      expect(await testPrisma.department.count({ where: { id: reloaded.department.id } })).toBe(1);
      if (move.statusCode === 200) {
        // Move to the leaf won; park the agent back so the next round starts clean and the leaf can go.
        await app.inject({
          method: 'PATCH',
          url: `/api/v1/agents/${agent.id}`,
          headers: authed(owner.cookie),
          payload: { departmentId: await departmentId(owner, 'Business Analysis') },
        });
      }
    }
  });

  it('rejects moving an agent into another organization’s department and leaves it unchanged', async () => {
    const owner = await signUp(app);
    const stranger = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const foreign = await departmentId(stranger, 'Business Analysis');
    const response = await app.inject({
      method: 'PATCH',
      url: `/api/v1/agents/${agent.id}`,
      headers: authed(owner.cookie),
      payload: { departmentId: foreign },
    });
    expect(response.statusCode).toBe(404);
    const reloaded = agentSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) })).json(),
    );
    expect(reloaded.department.id).toBe(agent.department.id);
  });

  it('audits only changed fields and skips audit for no-op updates', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    const patch = (payload: Record<string, unknown>) =>
      app.inject({ method: 'PATCH', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie), payload });
    const count = () =>
      testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'agent.updated' } });

    expect((await patch({ name: 'Ada' })).statusCode).toBe(200);
    expect(await count()).toBe(0);

    expect((await patch({ name: 'Ada', enabled: false })).statusCode).toBe(200);
    expect(await count()).toBe(1);
    const row = await testPrisma.auditLog.findFirstOrThrow({
      where: { organizationId: owner.organizationId, action: 'agent.updated' },
    });
    expect(row.metadata).toEqual({ changedFields: ['enabled'], enabled: false });
  });

  it('creates exactly one CEO under concurrent requests', async () => {
    const owner = await signUp(app);
    const executive = await departmentId(owner, 'Executive Office');
    const responses = await Promise.all(
      [1, 2, 3].map((n) => createAgent(owner, { role: 'CEO', name: `Chief ${n}`, departmentId: executive })),
    );
    expect(responses.map((r) => r.statusCode).sort()).toEqual([201, 409, 409]);
    expect(await testPrisma.agent.count({ where: { organizationId: owner.organizationId, role: 'CEO' } })).toBe(1);
  });
});

describe('agent audit coverage', () => {
  it('audits config version creation and agent archiving', async () => {
    const owner = await signUp(app);
    const agent = agentSchema.parse((await createAgent(owner)).json());
    expect((await newVersion(owner, agent.id, { ...config, model: 'claude-opus-5-5' })).statusCode).toBe(201);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'agent.config_version_created' } })).toBe(1);
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'agent.archived' } })).toBe(0);
    await app.inject({ method: 'DELETE', url: `/api/v1/agents/${agent.id}`, headers: authed(owner.cookie) });
    const archived = await testPrisma.auditLog.findMany({ where: { organizationId: owner.organizationId, action: 'agent.archived' } });
    expect(archived).toHaveLength(1);
    expect(archived[0]).toMatchObject({ targetId: agent.id, actorUserId: owner.userId, metadata: { name: 'Ada', role: 'BUSINESS_ANALYST' } });
    expect(await testPrisma.auditLog.count({ where: { organizationId: owner.organizationId, action: 'agent.deleted' } })).toBe(0);
  });
});
