import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FakeTransport } from '@aico/agent-runtime';
import { RUN_EVENT_PREVIEW_FIELDS, runEventListResponseSchema, runListResponseSchema } from '@aico/shared';
import {
  authed,
  createAgentViaApi,
  createMemberSession,
  createTestApp,
  setOrganization,
  signUp,
  startProject,
  testPrisma,
} from '../../../test/helpers.ts';
import { runProjectWork } from '../../../test/orchestration.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

async function ranProject(transport?: FakeTransport) {
  const owner = await signUp(app);
  await setOrganization(owner.organizationId, { requirePlanApproval: false });
  const ceo = await createAgentViaApi(app, owner, 'CEO');
  await createAgentViaApi(app, owner, 'BUSINESS_ANALYST');
  const project = await startProject(app, owner);
  await runProjectWork(project.id, transport);
  return { owner, ceo, project };
}

describe('GET /runs', () => {
  it('lists runs newest first with agent, task, project, tokens and cost', async () => {
    const { owner, ceo, project } = await ranProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await app.inject({ method: 'GET', url: '/api/v1/runs', headers: authed(viewer.cookie) });
    expect(response.statusCode).toBe(200);
    const page = runListResponseSchema.parse(response.json());
    expect(page.items.map((r) => r.agent.role)).toEqual(['BUSINESS_ANALYST', 'CEO']);
    expect(page.items[1]).toMatchObject({
      projectId: project.id,
      projectName: 'Todo app',
      taskId: project.rootTaskId,
      taskTitle: 'Todo app',
      agent: { id: ceo.id },
      attempt: 1,
      maxAttempts: 3,
      status: 'succeeded',
      transport: 'fake',
      inputTokens: 1200,
      outputTokens: 350,
      costUsd: '0.004200',
      costUnknown: false,
    });

    const filtered = runListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/runs?agentId=${ceo.id}&status=succeeded&projectId=${project.id}`, headers: authed(viewer.cookie) })).json(),
    );
    expect(filtered.items).toHaveLength(1);
    const running = runListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/runs?status=running', headers: authed(viewer.cookie) })).json(),
    );
    expect(running.items).toEqual([]);
  });

  it('isolates organizations: filters by another organization’s ids return nothing', async () => {
    const { ceo, project } = await ranProject();
    const stranger = await signUp(app);
    const page = runListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: `/api/v1/runs?agentId=${ceo.id}&projectId=${project.id}`, headers: authed(stranger.cookie) })).json(),
    );
    expect(page.items).toEqual([]);
  });
});

describe('GET /runs/:id/events', () => {
  it('returns the timeline with preview fields only: no prompts, outputs or stderr detail (REQ-23)', async () => {
    const transport = new FakeTransport({ respond: (_req, i) => (i === 0 ? { kind: 'error' } : { kind: 'fixture' }) });
    const { owner, project } = await ranProject(transport);
    const run = await testPrisma.agentRun.findFirstOrThrow({ where: { taskId: project.rootTaskId, attempt: 1 } });
    const raw = await testPrisma.agentEvent.findMany({ where: { runId: run.id } });
    expect(JSON.stringify(raw)).toContain('injected');

    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await app.inject({ method: 'GET', url: `/api/v1/runs/${run.id}/events`, headers: authed(viewer.cookie) });
    expect(response.statusCode).toBe(200);
    const timeline = runEventListResponseSchema.parse(response.json());
    expect(timeline).toMatchObject({ runId: run.id, truncated: false });
    expect(timeline.items.map((e) => e.type)).toEqual(['run.started', 'model.call', 'model.result', 'run.finished']);
    const body = response.body;
    for (const forbidden of ['injected', 'detail', '"prompt"', 'Build a todo app', 'systemSha256']) expect(body).not.toContain(forbidden);
    const result = timeline.items.find((e) => e.type === 'model.result')!;
    expect(result.payload).toMatchObject({ callIndex: 0, error: { category: 'model_error', message: expect.any(String) } });
    for (const item of timeline.items) {
      for (const key of Object.keys(item.payload)) expect(RUN_EVENT_PREVIEW_FIELDS).toContain(key);
    }
  });

  it('previews validation issues as a count only (sec L1)', async () => {
    const transport = new FakeTransport({ respond: (_req, i) => (i === 0 ? { kind: 'invalid' } : { kind: 'fixture' }) });
    const { owner, project } = await ranProject(transport);
    const run = await testPrisma.agentRun.findFirstOrThrow({ where: { taskId: project.rootTaskId } });
    const response = await app.inject({ method: 'GET', url: `/api/v1/runs/${run.id}/events`, headers: authed(owner.cookie) });
    const rejected = runEventListResponseSchema.parse(response.json()).items.find((e) => e.type === 'output.rejected')!;
    expect(rejected.payload).toEqual({ callIndex: 0, schemaId: 'ceo.delegation', issueCount: expect.any(Number) });
    expect(rejected.payload.issueCount).toBeGreaterThan(0);
    expect(response.body).not.toContain('"issues"');
  });

  it('returns 404 for another organization’s run', async () => {
    const { project } = await ranProject();
    const run = await testPrisma.agentRun.findFirstOrThrow({ where: { taskId: project.rootTaskId } });
    const stranger = await signUp(app);
    expect((await app.inject({ method: 'GET', url: `/api/v1/runs/${run.id}/events`, headers: authed(stranger.cookie) })).statusCode).toBe(404);
  });
});
