import { chmodSync, unlinkSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { Writable } from 'node:stream';
import type { FastifyInstance } from 'fastify';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FAKE_OUTPUTS, FakeTransport } from '@aico/agent-runtime';
import { artifactStorageKey, uuidv7 } from '@aico/artifact-store';
import { createLogger } from '@aico/observability';
import { Orchestrator } from '@aico/orchestration';
import {
  artifactDetailSchema,
  artifactListResponseSchema,
  errorResponseSchema,
  handoffListResponseSchema,
  projectDetailSchema,
} from '@aico/shared';
import {
  authed,
  createMemberSession,
  createTestApp,
  registerPlanningTeam,
  setOrganization,
  signUp,
  startProject,
  testArtifactStore,
  testPrisma,
  type TestSession,
} from '../../../test/helpers.ts';
import { moveProjectJobs, runProjectWork } from '../../../test/orchestration.ts';

let app: FastifyInstance;
const logLines: string[] = [];
beforeAll(async () => {
  const logStream = new Writable({
    write(chunk: Buffer, _encoding, callback) {
      logLines.push(chunk.toString());
      callback();
    },
  });
  app = await createTestApp({ LOG_LEVEL: 'error' }, { logStream });
});
afterAll(() => app.close());

const get = (session: TestSession, url: string) => app.inject({ method: 'GET', url: `/api/v1${url}`, headers: authed(session.cookie) });

/** An organization whose planning chain ran to completion on the fake transport. */
async function plannedProject(transport?: FakeTransport) {
  const owner = await signUp(app);
  await setOrganization(owner.organizationId, { requirePlanApproval: false });
  await registerPlanningTeam(app, owner);
  const project = await startProject(app, owner);
  await runProjectWork(project.id, transport);
  const artifacts = await testPrisma.artifact.findMany({ where: { projectId: project.id }, orderBy: { id: 'asc' } });
  const [requirements, backlog, plan] = artifacts;
  return { owner, project, artifacts, requirements: requirements!, backlog: backlog!, plan: plan! };
}

/** Seeds version 2 of an artifact (C-5: Phase 3 itself only ever writes version 1). */
async function seedVersion(base: Awaited<ReturnType<typeof plannedProject>>['requirements'], content: unknown) {
  const id = uuidv7();
  const storageKey = artifactStorageKey({ organizationId: base.organizationId, projectId: base.projectId, artifactId: id });
  const { sha256, size } = await testArtifactStore.put(storageKey, Buffer.from(JSON.stringify(content)));
  return testPrisma.artifact.create({ data: { ...base, id, version: base.version + 1, storageKey, sha256, sizeBytes: size, createdAt: new Date() } });
}

describe('GET /artifacts (REQ-20, AC-14)', () => {
  it('lists the latest version per task, newest first, with filters, history and cursor pagination', async () => {
    const { owner, project, requirements, backlog, plan } = await plannedProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await get(viewer, '/artifacts');
    expect(response.statusCode).toBe(200);
    const page = artifactListResponseSchema.parse(response.json());
    expect(page.items.map((a) => a.id)).toEqual([plan.id, backlog.id, requirements.id]);
    expect(page.items[2]).toMatchObject({
      kind: 'requirements',
      version: 1,
      title: 'Specify requirements',
      schemaId: 'business_analyst.requirements',
      schemaVersion: 2,
      project: { id: project.id, name: 'Todo app' },
      task: { id: requirements.taskId, title: 'Specify requirements', status: 'succeeded' },
      createdByAgent: { role: 'BUSINESS_ANALYST' },
      sha256: requirements.sha256,
      sizeBytes: requirements.sizeBytes,
    });
    expect(JSON.stringify(page)).not.toContain('storageKey');
    expect(JSON.stringify(page)).not.toContain('functionalRequirements');

    const v2 = await seedVersion(requirements, { ...FAKE_OUTPUTS['business_analyst.requirements'], summary: 'Revised.' });
    const latest = artifactListResponseSchema.parse((await get(viewer, `/artifacts?projectId=${project.id}&kind=requirements`)).json());
    expect(latest.items.map((a) => [a.id, a.version])).toEqual([[v2.id, 2]]);
    const history = artifactListResponseSchema.parse((await get(viewer, `/artifacts?projectId=${project.id}&kind=requirements&allVersions=true`)).json());
    expect(history.items.map((a) => a.version)).toEqual([2, 1]);

    const first = artifactListResponseSchema.parse((await get(viewer, '/artifacts?limit=2&allVersions=true')).json());
    expect(first.items).toHaveLength(2);
    const second = artifactListResponseSchema.parse((await get(viewer, `/artifacts?limit=2&allVersions=true&cursor=${first.nextCursor}`)).json());
    expect(second.items.map((a) => a.id)).toEqual([backlog.id, requirements.id]);
    expect(second.nextCursor).toBeNull();

    expect((await get(viewer, '/artifacts?kind=architecture')).statusCode).toBe(400);
    expect((await get(viewer, '/artifacts?allVersions=maybe')).statusCode).toBe(400);
  });
});

describe('GET /artifacts/:id (REQ-21, REQ-22, AC-14)', () => {
  it('returns verified content, the task’s versions and the inputs the task was given', async () => {
    const { owner, requirements, backlog, plan } = await plannedProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const detail = artifactDetailSchema.parse((await get(viewer, `/artifacts/${plan.id}`)).json());
    expect(detail).toMatchObject({ id: plan.id, kind: 'technical_plan', versions: [{ id: plan.id, version: 1 }] });
    expect(detail.content).toEqual(FAKE_OUTPUTS['engineering_lead.technical_plan']);
    expect(detail.inputArtifacts).toEqual([
      { id: requirements.id, kind: 'requirements', version: 1, title: requirements.title },
      { id: backlog.id, kind: 'backlog', version: 1, title: backlog.title },
    ]);
    const first = artifactDetailSchema.parse((await get(viewer, `/artifacts/${requirements.id}`)).json());
    expect(first.inputArtifacts).toEqual([]);

    const v2 = await seedVersion(requirements, { ...FAKE_OUTPUTS['business_analyst.requirements'], summary: 'Revised.' });
    const withHistory = artifactDetailSchema.parse((await get(viewer, `/artifacts/${requirements.id}`)).json());
    expect(withHistory.versions.map((v) => [v.id, v.version])).toEqual([
      [requirements.id, 1],
      [v2.id, 2],
    ]);
  });

  it('never serves tampered or missing content: 500 ARTIFACT_UNAVAILABLE with an operator log', async () => {
    const { owner, requirements, backlog } = await plannedProject();
    const file = path.join(testArtifactStore.root, requirements.storageKey);
    chmodSync(file, 0o600);
    writeFileSync(file, JSON.stringify({ ...FAKE_OUTPUTS['business_analyst.requirements'], summary: 'TAMPERED CONTENT' }));
    for (const url of [`/artifacts/${requirements.id}`, `/artifacts/${requirements.id}/markdown`]) {
      const response = await get(owner, url);
      expect(response.statusCode, url).toBe(500);
      expect(errorResponseSchema.parse(response.json()).error.code).toBe('ARTIFACT_UNAVAILABLE');
      expect(response.body).not.toContain('TAMPERED');
      expect(response.body).not.toContain(testArtifactStore.root);
    }
    expect(logLines.some((line) => line.includes(requirements.id) && line.includes('integrity'))).toBe(true);

    unlinkSync(path.join(testArtifactStore.root, backlog.storageKey));
    const missing = await get(owner, `/artifacts/${backlog.id}`);
    expect(missing.statusCode).toBe(500);
    expect(errorResponseSchema.parse(missing.json()).error.code).toBe('ARTIFACT_UNAVAILABLE');
    expect(logLines.some((line) => line.includes(backlog.id) && line.includes('not_found'))).toBe(true);
  });
});

describe('GET /artifacts/:id/markdown (REQ-23, AC-15)', () => {
  it('sends an escaped attachment with fixed headers', async () => {
    const evil = '<b>bold</b> [a](javascript:x) https://evil.example | --- |\nsecond line';
    const ba = FAKE_OUTPUTS['business_analyst.requirements'];
    const transport = new FakeTransport({
      respond: (req) =>
        req.outputSchemaId === 'business_analyst.requirements'
          ? {
              kind: 'output',
              output: { ...ba, summary: evil, functionalRequirements: [{ id: 'FR-1', statement: evil, priority: 'must' }, ba.functionalRequirements[1]!] },
            }
          : { kind: 'fixture' },
    });
    const { owner, requirements } = await plannedProject(transport);
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await get(viewer, `/artifacts/${requirements.id}/markdown`);
    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toBe('text/markdown; charset=utf-8');
    expect(response.headers['content-disposition']).toBe('attachment; filename="requirements-v1.md"');
    expect(response.headers['x-content-type-options']).toBe('nosniff');
    const md = response.body;
    expect(md).toContain('# Specify requirements');
    expect(md).not.toMatch(/<b>/);
    expect(md).not.toMatch(/\]\(javascript/);
    expect(md).not.toContain('https://evil');
    expect(md).not.toContain('\nsecond line');
    const row = md.split('\n').find((line) => line.startsWith('| FR-1'))!;
    expect(row.split(/(?<!\\)\|/).length).toBe(5);
  });
});

describe('GET /projects/:id/handoffs (REQ-24, AC-16)', () => {
  it('returns the root, the delegations and the engineering tasks in execution order with artifacts in and out (Q-1)', async () => {
    // Given the fake CEO plan, which lists the technical plan first, then the backlog, then the requirements,
    // when the chain has run, then the timeline follows the dependency order: BA, then PM, then Eng Lead.
    const { owner, project, requirements, backlog, plan } = await plannedProject();
    const viewer = await createMemberSession(app, owner.organizationId, 'VIEWER');
    const response = await get(viewer, `/projects/${project.id}/handoffs`);
    expect(response.statusCode).toBe(200);
    const timeline = handoffListResponseSchema.parse(response.json());
    expect(timeline).toMatchObject({ projectId: project.id, truncated: false });
    expect(timeline.items.map((h) => [h.from.kind, h.from.role, h.to.role, h.task.status])).toEqual([
      ['owner', null, 'CEO', 'succeeded'],
      ['agent', 'CEO', 'BUSINESS_ANALYST', 'succeeded'],
      ['agent', 'CEO', 'PRODUCT_MANAGER', 'succeeded'],
      ['agent', 'CEO', 'ENGINEERING_LEAD', 'succeeded'],
      // Phase 5: the orchestrator's test plan task (no creating agent), then the Eng Lead's tasks.
      ['owner', null, 'QA', 'blocked'],
      ...['UI_UX', 'BACKEND', 'FRONTEND', 'SECURITY', 'QA'].map((role) => ['agent', 'ENGINEERING_LEAD', role, 'blocked']),
    ]);
    const [root, ba, pm, el, fe] = timeline.items;
    expect(root).toMatchObject({ from: { user: { id: owner.userId } }, objective: 'Build a todo app.', latestRun: { attempt: 1, status: 'succeeded' } });
    const ref = (a: typeof requirements) => ({ id: a.id, kind: a.kind, version: a.version, title: a.title });
    expect(ba).toMatchObject({ artifactsIn: [], artifactsOut: [ref(requirements)] });
    expect(pm).toMatchObject({ artifactsIn: [ref(requirements)], artifactsOut: [ref(backlog)] });
    expect(el).toMatchObject({ artifactsIn: [ref(requirements), ref(backlog)], artifactsOut: [ref(plan)] });
    expect(fe).toMatchObject({ to: { role: 'QA', agent: null }, latestRun: null, task: { delegationKey: 'qa-test-plan', blockedReason: 'no_eligible_agent' } });
    // Engineering tasks follow the Eng Lead entry, each after the tasks it depends on.
    const keys = timeline.items.slice(4).map((h) => h.task.delegationKey);
    expect(keys).toEqual(['qa-test-plan', 'design-ui', 'api', 'web', 'security-review', 'qa']);
  });
});

describe('project detail and board fields (REQ-25, AC-18)', () => {
  it('adds artifacts per task and trace ids and estimates on engineering tasks', async () => {
    const { owner, project, requirements } = await plannedProject();
    const detail = projectDetailSchema.parse((await get(owner, `/projects/${project.id}`)).json());
    const ba = detail.tasks.find((t) => t.assigneeRole === 'BUSINESS_ANALYST')!;
    expect(ba.artifacts).toEqual([{ id: requirements.id, kind: 'requirements', version: 1, title: requirements.title }]);
    const el = detail.tasks.find((t) => t.assigneeRole === 'ENGINEERING_LEAD')!;
    const engineering = detail.tasks.filter((t) => t.parentTaskId === el.id);
    // The five Eng Lead tasks and the orchestrator's test plan task (Phase 5, REQ-10).
    expect(engineering).toHaveLength(6);
    expect(engineering.find((t) => t.delegationKey === 'qa-test-plan')).toMatchObject({ estimate: null, traceIds: [], parentRole: 'ENGINEERING_LEAD', createdByAgentId: null });
    expect(engineering.find((t) => t.delegationKey === 'web')).toMatchObject({
      traceIds: ['ST-1', 'ST-2'],
      estimate: 'm',
      // Phase 4: without a frontend agent the task cannot run, which fails the project.
      blockedReason: 'no_eligible_agent',
      artifacts: [],
      latestPullRequest: null,
      earlierPullRequests: [],
    });
    expect(detail.tasks[0]).toMatchObject({ traceIds: [], estimate: null });
    expect(detail.status).toBe('failed');
  });

  it('reports a storage failure kind on runs (input_integrity)', async () => {
    const owner = await signUp(app);
    await setOrganization(owner.organizationId, { requirePlanApproval: false });
    await registerPlanningTeam(app, owner);
    const project = await startProject(app, owner);
    const transport = new FakeTransport();
    // Run CEO and BA, then damage the requirements object before the PM runs.
    const queue = `api-test-${uuidv7()}`;
    const orchestrator = new Orchestrator({ prisma: testPrisma, transport, artifactStore: testArtifactStore, logger: createLogger({ name: 't', level: 'silent' }), queue, workerId: 't' });
    await moveProjectJobs(project.id, queue);
    await orchestrator.drain(1);
    await moveProjectJobs(project.id, queue);
    await orchestrator.drain(1);
    const requirements = await testPrisma.artifact.findFirstOrThrow({ where: { projectId: project.id } });
    unlinkSync(path.join(testArtifactStore.root, requirements.storageKey));
    await moveProjectJobs(project.id, queue);
    await orchestrator.drain();
    const detail = projectDetailSchema.parse((await get(owner, `/projects/${project.id}`)).json());
    const pmRun = detail.runs.find((r) => r.failureCategory === 'storage_error');
    expect(pmRun).toMatchObject({ storageFailure: 'input_integrity', retryable: false });
    expect(detail.runs.filter((r) => r.storageFailure !== null)).toHaveLength(1);
    const activity = await get(owner, `/runs?projectId=${project.id}`);
    expect((activity.json() as { items: { storageFailure: string | null }[] }).items.map((r) => r.storageFailure)).toContain('input_integrity');
  });
});
