import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  agentSchema,
  departmentListResponseSchema,
  errorResponseSchema,
  projectDetailSchema,
  projectListResponseSchema,
} from '@aico/shared';
import { authed, createMemberSession, createTestApp, signUp, testPrisma, type TestSession } from '../../../test/helpers.ts';

let app: FastifyInstance;
beforeAll(async () => {
  app = await createTestApp();
});
afterAll(() => app.close());

const config = {
  provider: 'anthropic',
  model: 'claude-haiku-5-5',
  systemInstructions: 'Lead the company.',
  capabilities: [],
  maxTokensPerRun: null,
};

async function departmentId(session: TestSession, name: string): Promise<string> {
  const response = await app.inject({ method: 'GET', url: '/api/v1/departments', headers: authed(session.cookie) });
  return departmentListResponseSchema.parse(response.json()).items.find((d) => d.name === name)!.id;
}

async function createAgent(session: TestSession, role: 'CEO' | 'BUSINESS_ANALYST', name: string = role) {
  const response = await app.inject({
    method: 'POST',
    url: '/api/v1/agents',
    headers: authed(session.cookie),
    payload: {
      name,
      role,
      departmentId: await departmentId(session, role === 'CEO' ? 'Executive Office' : 'Business Analysis'),
      config,
    },
  });
  if (response.statusCode !== 201) throw new Error(response.body);
  return agentSchema.parse(response.json());
}

function createProject(session: TestSession, payload: Record<string, unknown> = { name: 'Todo app', brief: 'Build a todo app.' }) {
  return app.inject({ method: 'POST', url: '/api/v1/projects', headers: authed(session.cookie), payload });
}

async function counts(organizationId: string) {
  const [projects, tasks, jobs, audits] = await Promise.all([
    testPrisma.project.count({ where: { organizationId } }),
    testPrisma.task.count({ where: { organizationId } }),
    testPrisma.job.count({ where: { organizationId } }),
    testPrisma.auditLog.count({ where: { organizationId, action: 'project.created' } }),
  ]);
  return { projects, tasks, jobs, audits };
}

describe('POST /projects', () => {
  it('creates the project, the CEO root task, its job and an audit row in one go', async () => {
    const owner = await signUp(app);
    const ceo = await createAgent(owner, 'CEO');
    const response = await createProject(owner);
    expect(response.statusCode).toBe(201);
    const project = projectDetailSchema.parse(response.json());
    expect(project).toMatchObject({ name: 'Todo app', brief: 'Build a todo app.', status: 'active', totalCostUsd: null, totalCostPartial: false, totalTokens: 0 });
    expect(project.createdBy.id).toBe(owner.userId);
    expect(project.tasks).toHaveLength(1);
    const root = project.tasks[0]!;
    expect(root).toMatchObject({
      parentTaskId: null,
      title: 'Todo app',
      objective: 'Build a todo app.',
      assigneeRole: 'CEO',
      assignee: { id: ceo.id, name: 'CEO', role: 'CEO', archived: false, enabled: true, suspended: false },
      createdByAgentId: null,
      status: 'queued',
      blockedReason: null,
      outputSchemaId: 'ceo.delegation',
      hasOutput: false,
      attempts: 0,
      maxAttempts: 3,
    });
    expect(project.runs).toEqual([]);
    expect(project.totals).toEqual({
      runCount: 0,
      inputTokens: 0,
      outputTokens: 0,
      cacheReadTokens: 0,
      cacheWriteTokens: 0,
      costUsd: null,
      costPartial: false,
    });

    const jobs = await testPrisma.job.findMany({ where: { organizationId: owner.organizationId } });
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      kind: 'run_task',
      queue: 'orchestration',
      status: 'queued',
      idempotencyKey: `task:${root.id}`,
      payload: { taskId: root.id },
      maxAttempts: 3,
    });
    const audit = await testPrisma.auditLog.findFirstOrThrow({
      where: { organizationId: owner.organizationId, action: 'project.created' },
    });
    expect(audit).toMatchObject({ actorUserId: owner.userId, targetType: 'project', targetId: project.id, metadata: { name: 'Todo app' } });
  });

  it('lets admins create projects', async () => {
    const owner = await signUp(app);
    await createAgent(owner, 'CEO');
    const admin = await createMemberSession(app, owner.organizationId, 'ADMIN');
    expect((await createProject(admin)).statusCode).toBe(201);
  });

  it('returns 409 NO_CEO_AGENT and writes nothing without an eligible CEO', async () => {
    const owner = await signUp(app);
    const expectNoCeo = async () => {
      const response = await createProject(owner);
      expect(response.statusCode).toBe(409);
      expect(errorResponseSchema.parse(response.json()).error.code).toBe('NO_CEO_AGENT');
      expect(await counts(owner.organizationId)).toEqual({ projects: 0, tasks: 0, jobs: 0, audits: 0 });
    };
    await expectNoCeo();

    const ceo = await createAgent(owner, 'CEO');
    await testPrisma.agent.update({ where: { id: ceo.id }, data: { enabled: false } });
    await expectNoCeo();

    await testPrisma.agent.update({
      where: { id: ceo.id },
      data: { enabled: true, suspendedAt: new Date(), suspendedReason: 'max_tokens_per_run' },
    });
    await expectNoCeo();

    await testPrisma.agent.update({ where: { id: ceo.id }, data: { suspendedAt: null, suspendedReason: null, archivedAt: new Date() } });
    await expectNoCeo();
  });

  it('caps active projects per organization at 5 with 409 TOO_MANY_ACTIVE_PROJECTS', async () => {
    const owner = await signUp(app);
    await createAgent(owner, 'CEO');
    const ids: string[] = [];
    for (let i = 0; i < 5; i++) {
      const response = await createProject(owner, { name: `P${i}`, brief: 'b' });
      expect(response.statusCode).toBe(201);
      ids.push(projectDetailSchema.parse(response.json()).id);
    }
    const before = await counts(owner.organizationId);
    const refused = await createProject(owner, { name: 'P5', brief: 'b' });
    expect(refused.statusCode).toBe(409);
    expect(errorResponseSchema.parse(refused.json()).error.code).toBe('TOO_MANY_ACTIVE_PROJECTS');
    expect(await counts(owner.organizationId)).toEqual(before);

    // Finished projects do not count.
    await testPrisma.project.update({ where: { id: ids[0]! }, data: { status: 'completed' } });
    expect((await createProject(owner, { name: 'P6', brief: 'b' })).statusCode).toBe(201);
  });

  it('enforces the active-project cap under concurrent requests', async () => {
    const owner = await signUp(app);
    await createAgent(owner, 'CEO');
    for (let i = 0; i < 4; i++) await createProject(owner, { name: `P${i}`, brief: 'b' });
    const statuses = await Promise.all([0, 1, 2].map((i) => createProject(owner, { name: `C${i}`, brief: 'b' }).then((r) => r.statusCode)));
    expect(statuses.sort()).toEqual([201, 409, 409]);
    expect(await testPrisma.project.count({ where: { organizationId: owner.organizationId, status: 'active' } })).toBe(5);
  });

  it('forbids viewers', async () => {
    const owner = await signUp(app);
    await createAgent(owner, 'CEO');
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await createProject(viewer);
    expect(response.statusCode).toBe(403);
    expect(errorResponseSchema.parse(response.json()).error.code).toBe('FORBIDDEN');
    expect((await counts(owner.organizationId)).projects).toBe(0);
  });

  it('rejects invalid briefs and names', async () => {
    const owner = await signUp(app);
    await createAgent(owner, 'CEO');
    for (const payload of [
      { name: 'P', brief: '' },
      { name: 'P', brief: '   \n  ' },
      { name: 'P', brief: 'a\u0000b' },
      { name: 'P', brief: 'x'.repeat(20_001) },
      { name: '', brief: 'b' },
      { name: 'n'.repeat(121), brief: 'b' },
      { brief: 'b' },
    ]) {
      const response = await createProject(owner, payload);
      expect(response.statusCode, JSON.stringify(payload).slice(0, 40)).toBe(400);
      expect(errorResponseSchema.parse(response.json()).error.code).toBe('VALIDATION_FAILED');
    }
    expect((await counts(owner.organizationId)).projects).toBe(0);
  });
});

describe('GET /projects', () => {
  it('lists newest first and pages through every project exactly once', async () => {
    const owner = await signUp(app);
    await createAgent(owner, 'CEO');
    const created: string[] = [];
    for (let i = 0; i < 5; i++) {
      created.push(projectDetailSchema.parse((await createProject(owner, { name: `P${i}`, brief: 'b' })).json()).id);
    }
    const seen: string[] = [];
    let cursor: string | null = null;
    do {
      const url: string = `/api/v1/projects?limit=2${cursor ? `&cursor=${cursor}` : ''}`;
      const page = projectListResponseSchema.parse(
        (await app.inject({ method: 'GET', url, headers: authed(owner.cookie) })).json(),
      );
      seen.push(...page.items.map((p) => p.id));
      cursor = page.nextCursor;
    } while (cursor);
    expect(seen).toEqual([...created].reverse());
  });

  it('lets viewers read the list and the detail', async () => {
    const owner = await signUp(app);
    await createAgent(owner, 'CEO');
    const project = projectDetailSchema.parse((await createProject(owner)).json());
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const list = await app.inject({ method: 'GET', url: '/api/v1/projects', headers: authed(viewer.cookie) });
    expect(projectListResponseSchema.parse(list.json()).items.map((p) => p.id)).toEqual([project.id]);
    const detail = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}`, headers: authed(viewer.cookie) });
    expect(detail.statusCode).toBe(200);
  });

  it('hides other organizations’ projects', async () => {
    const owner = await signUp(app);
    await createAgent(owner, 'CEO');
    const project = projectDetailSchema.parse((await createProject(owner)).json());
    const stranger = await signUp(app);
    const detail = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}`, headers: authed(stranger.cookie) });
    expect(detail.statusCode).toBe(404);
    expect(errorResponseSchema.parse(detail.json()).error.code).toBe('NOT_FOUND');
    const list = await app.inject({
      method: 'GET',
      url: `/api/v1/projects?cursor=ffffffff-ffff-7fff-bfff-ffffffffffff`,
      headers: authed(stranger.cookie),
    });
    expect(projectListResponseSchema.parse(list.json()).items).toEqual([]);
    expect(list.body).not.toContain(project.id);
  });

  it('returns 400 for a malformed id and 404 for an unknown one', async () => {
    const owner = await signUp(app);
    expect((await app.inject({ method: 'GET', url: '/api/v1/projects/nope', headers: authed(owner.cookie) })).statusCode).toBe(400);
    expect(
      (
        await app.inject({
          method: 'GET',
          url: '/api/v1/projects/0190a000-0000-7000-8000-000000000000',
          headers: authed(owner.cookie),
        })
      ).statusCode,
    ).toBe(404);
  });
});

describe('GET /projects/:id with runs', () => {
  it('reports tasks, dependencies, runs, tokens and costs that reconcile with the totals', async () => {
    const owner = await signUp(app);
    const ceo = await createAgent(owner, 'CEO');
    const ba = await createAgent(owner, 'BUSINESS_ANALYST', 'Analyst');
    const project = projectDetailSchema.parse((await createProject(owner)).json());
    const root = project.tasks[0]!;
    const organizationId = owner.organizationId;
    const ceoOutput = { summary: 'Plan', delegations: [] };

    await testPrisma.task.update({ where: { id: root.id }, data: { status: 'succeeded', output: ceoOutput, attempts: 2 } });
    const child = await testPrisma.task.create({
      data: {
        organizationId,
        projectId: project.id,
        parentTaskId: root.id,
        title: 'Requirements',
        objective: 'Write them.',
        acceptanceCriteria: ['Stories exist.'],
        assigneeRole: 'BUSINESS_ANALYST',
        assigneeAgentId: ba.id,
        createdByAgentId: ceo.id,
        delegationKey: 'requirements',
        status: 'running',
        outputSchemaId: 'business_analyst.requirements',
        output: { leaked: true },
      },
    });
    const blocked = await testPrisma.task.create({
      data: {
        organizationId,
        projectId: project.id,
        parentTaskId: root.id,
        title: 'Backlog',
        objective: 'Plan it.',
        acceptanceCriteria: ['Backlog exists.'],
        assigneeRole: 'PRODUCT_MANAGER',
        createdByAgentId: ceo.id,
        delegationKey: 'backlog',
        status: 'blocked',
        blockedReason: 'role_not_runnable_until_phase_3',
        outputSchemaId: 'business_analyst.requirements',
      },
    });
    await testPrisma.taskDependency.create({ data: { organizationId, taskId: blocked.id, dependsOnTaskId: child.id } });

    const runBase = {
      organizationId,
      projectId: project.id,
      idempotencyKey: `task:${root.id}`,
      traceId: 'a'.repeat(32),
      model: 'claude-haiku-5-5',
    };
    const failedRun = await testPrisma.agentRun.create({
      data: {
        ...runBase,
        taskId: root.id,
        agentId: ceo.id,
        agentConfigVersionId: ceo.currentConfig.id,
        attempt: 1,
        status: 'failed',
        transport: 'claude-cli',
        startedAt: new Date(),
        finishedAt: new Date(),
        failureCategory: 'model_error',
        failureMessage: 'The model call failed.',
        retryable: true,
      },
    });
    const okRun = await testPrisma.agentRun.create({
      data: {
        ...runBase,
        taskId: root.id,
        agentId: ceo.id,
        agentConfigVersionId: ceo.currentConfig.id,
        attempt: 2,
        status: 'succeeded',
        transport: 'claude-cli',
        startedAt: new Date(),
        finishedAt: new Date(),
      },
    });
    const baRun = await testPrisma.agentRun.create({
      data: {
        ...runBase,
        idempotencyKey: `task:${child.id}`,
        taskId: child.id,
        agentId: ba.id,
        agentConfigVersionId: ba.currentConfig.id,
        attempt: 1,
        status: 'running',
        transport: 'fake',
        startedAt: new Date(),
      },
    });
    const cost = (runId: string, taskId: string, agentId: string, versionId: string, tokens: number, costUsd: string) => ({
      organizationId,
      projectId: project.id,
      taskId,
      runId,
      agentId,
      agentConfigVersionId: versionId,
      model: 'claude-haiku-5-5',
      transport: 'claude-cli',
      inputTokens: tokens,
      outputTokens: tokens * 2,
      cacheReadTokens: tokens * 3,
      cacheWriteTokens: tokens * 4,
      costUsd,
      costSource: 'transport_reported' as const,
    });
    await testPrisma.costRecord.createMany({
      data: [
        cost(failedRun.id, root.id, ceo.id, ceo.currentConfig.id, 1, '0.000100'),
        cost(okRun.id, root.id, ceo.id, ceo.currentConfig.id, 10, '0.001000'),
        cost(okRun.id, root.id, ceo.id, ceo.currentConfig.id, 20, '0.002000'),
        cost(baRun.id, child.id, ba.id, ba.currentConfig.id, 100, '0.010001'),
      ],
    });
    await testPrisma.agent.update({ where: { id: ba.id }, data: { archivedAt: new Date() } });

    const response = await app.inject({ method: 'GET', url: `/api/v1/projects/${project.id}`, headers: authed(owner.cookie) });
    expect(response.statusCode).toBe(200);
    const detail = projectDetailSchema.parse(response.json());

    expect(detail.tasks.map((t) => t.id)).toEqual([root.id, child.id, blocked.id]);
    expect(detail.tasks[0]).toMatchObject({ status: 'succeeded', hasOutput: true, attempts: 2 });
    // Outputs are served on demand (REQ-21); a running task's stray output is never exposed.
    expect(JSON.stringify(detail)).not.toContain('leaked');
    expect(detail.tasks[1]).toMatchObject({
      status: 'running',
      hasOutput: false,
      delegationKey: 'requirements',
      createdByAgentId: ceo.id,
      assignee: { id: ba.id, archived: true },
    });
    expect(detail.tasks[2]).toMatchObject({
      assignee: null,
      assigneeRole: 'PRODUCT_MANAGER',
      blockedReason: 'role_not_runnable_until_phase_3',
      dependsOnTaskIds: [child.id],
    });

    expect(detail.runs.map((r) => r.id)).toEqual([failedRun.id, okRun.id, baRun.id]);
    expect(detail.runs[0]).toMatchObject({
      attempt: 1,
      status: 'failed',
      transport: 'claude-cli',
      failureCategory: 'model_error',
      failureMessage: 'The model call failed.',
      retryable: true,
      costUsd: '0.000100',
      inputTokens: 1,
      configVersion: 1,
      model: 'claude-haiku-5-5',
      agent: { id: ceo.id, name: 'CEO', role: 'CEO', archived: false, enabled: true, suspended: false },
    });
    expect(detail.runs[1]).toMatchObject({
      inputTokens: 30,
      outputTokens: 60,
      cacheReadTokens: 90,
      cacheWriteTokens: 120,
      costUsd: '0.003000',
    });
    expect(detail.runs[2]).toMatchObject({ transport: 'fake', costUsd: '0.010001', agent: { archived: true } });

    expect(detail.totals).toEqual({
      runCount: 3,
      inputTokens: 131,
      outputTokens: 262,
      cacheReadTokens: 393,
      cacheWriteTokens: 524,
      costUsd: '0.013101',
      costPartial: false,
    });
    expect(detail.totalCostUsd).toBe('0.013101');
    expect(detail.totalTokens).toBe(131 + 262 + 393 + 524);

    const list = projectListResponseSchema.parse(
      (await app.inject({ method: 'GET', url: '/api/v1/projects', headers: authed(owner.cookie) })).json(),
    );
    expect(list.items[0]).toMatchObject({ id: project.id, totalCostUsd: '0.013101', totalCostPartial: false, totalTokens: 131 + 262 + 393 + 524 });
  });
});
