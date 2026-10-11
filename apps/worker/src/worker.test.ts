import { mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it } from 'vitest';
import { FakeTransport } from '@aico/agent-runtime';
import { FakeSandboxRunner } from '@aico/execution-sandbox';
import { LocalGitProvider } from '@aico/git-provider';
import { createPrismaClient } from '@aico/database';
import { TEST_DATABASE_URL } from '@aico/database/testing';
import { createLogger } from '@aico/observability';
import { cancelProject, Orchestrator, StaticGitProviderResolver } from '@aico/orchestration';
import { createAgent, createCompany, createProject, testArtifactStore, uniqueQueue } from '@aico/orchestration/testing';
import { startHealthServer } from './health.ts';
import { Worker } from './worker.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
const scratch = mkdtempSync(path.join(tmpdir(), 'aico-worker-eng-'));
afterAll(async () => {
  await prisma.$disconnect();
  rmSync(scratch, { recursive: true, force: true });
});
const logger = createLogger({ name: 'worker-test', level: 'silent' });

function worker(transport = new FakeTransport(), concurrency = 2, heartbeatMs?: number) {
  const orchestrator = new Orchestrator({ prisma, transport, artifactStore: testArtifactStore(), logger, queue: uniqueQueue('worker'), workerId: 'test-worker', heartbeatMs });
  return { orchestrator, worker: new Worker({ orchestrator, concurrency, pollIntervalMs: 50, logger }) };
}

async function waitFor<T>(read: () => Promise<T>, done: (value: T) => boolean, timeoutMs = 20_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (done(value) || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}

describe('worker end to end (fake transport)', () => {
  it('takes a project from brief to completed: planning, test plan, design, four reviewed and merged pull requests (Phase 5)', async () => {
    const workspaceRoot = path.join(scratch, 'work');
    const orchestrator = new Orchestrator({
      prisma,
      transport: new FakeTransport(),
      artifactStore: testArtifactStore(),
      logger,
      queue: uniqueQueue('worker'),
      workerId: 'test-worker',
      engineering: { gitProviders: new StaticGitProviderResolver(new LocalGitProvider({ reposDir: path.join(scratch, 'repos') })), sandbox: new FakeSandboxRunner(), workspaceRoot, mergePollMs: 20 },
    });
    const w = new Worker({ orchestrator, concurrency: 2, pollIntervalMs: 50, logger });
    const company = await createCompany(prisma);
    const ctx = { organizationId: company.organizationId, userId: company.userId, departmentId: company.departmentId };
    for (const role of ['UI_UX', 'FRONTEND', 'BACKEND', 'SECURITY', 'QA'] as const) await createAgent(prisma, ctx, { role });
    const { project } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: orchestrator.queue });
    w.start();
    try {
      const finished = await waitFor(
        () => prisma.project.findUniqueOrThrow({ where: { id: project.id } }),
        (p) => p.status !== 'active',
      );
      expect(finished.status).toBe('completed');
    } finally {
      await w.stop();
    }
    const tasks = await prisma.task.findMany({ where: { projectId: project.id }, orderBy: { id: 'asc' } });
    expect(tasks.every((t) => t.status === 'succeeded')).toBe(true);
    expect(tasks.map((t) => t.assigneeRole)).toEqual(['CEO', 'ENGINEERING_LEAD', 'PRODUCT_MANAGER', 'BUSINESS_ANALYST', 'QA', 'UI_UX', 'BACKEND', 'FRONTEND', 'SECURITY', 'QA']);
    const runs = await prisma.agentRun.findMany({ where: { projectId: project.id } });
    // One top-level run per task, and two review runs per coding run (ADR 0013).
    expect(runs.filter((r) => r.parentRunId === null)).toHaveLength(10);
    expect(runs.filter((r) => r.parentRunId !== null)).toHaveLength(8);
    expect(await prisma.costRecord.count({ where: { projectId: project.id } })).toBe(18);
    expect((await prisma.artifact.findMany({ where: { projectId: project.id } })).map((a) => a.kind).sort()).toEqual([
      'backlog',
      'code_change',
      'code_change',
      'code_change',
      'code_change',
      'design_spec',
      'requirements',
      'technical_plan',
      'test_plan',
    ]);
    expect(await prisma.pullRequest.count({ where: { projectId: project.id, status: 'merged' } })).toBe(4);
    expect(await prisma.pullRequestReview.count({ where: { projectId: project.id } })).toBe(8);
    expect(readdirSync(path.join(workspaceRoot, 'ws'))).toEqual([]);
    expect(readdirSync(path.join(workspaceRoot, 'rv'))).toEqual([]);
  });

  it('runs several projects concurrently without double-processing', async () => {
    const { orchestrator, worker: w } = worker(new FakeTransport({ delayMs: 30 }), 3);
    const company = await createCompany(prisma);
    const projects: { id: string }[] = [];
    for (let i = 0; i < 4; i++) {
      projects.push((await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: orchestrator.queue })).project);
    }
    w.start();
    try {
      await waitFor(
        () => prisma.project.count({ where: { id: { in: projects.map((p) => p.id) }, status: 'active' } }),
        (active) => active === 0,
      );
    } finally {
      await w.stop();
    }
    const runs = await prisma.agentRun.findMany({ where: { projectId: { in: projects.map((p) => p.id) } } });
    expect(runs).toHaveLength(16);
    expect(runs.every((r) => r.attempt === 1 && r.status === 'succeeded')).toBe(true);
  });

  it('stops gracefully: an in-flight run is put back in line', async () => {
    const { orchestrator, worker: w } = worker(new FakeTransport({ delayMs: 60_000 }));
    const company = await createCompany(prisma);
    const { task, job } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: orchestrator.queue });
    w.start();
    await waitFor(
      () => prisma.task.findUniqueOrThrow({ where: { id: task.id } }),
      (t) => t.status === 'running',
    );
    await w.stop();
    expect(await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).toMatchObject({ status: 'queued', attempts: 0 });
    expect((await prisma.task.findUniqueOrThrow({ where: { id: task.id } })).status).toBe('queued');
    expect(w.inFlight).toBe(0);
  });
});

describe('owner cancel through the worker loop', () => {
  it('aborts the in-flight run at the next heartbeat and starts nothing else', async () => {
    const { orchestrator, worker: w } = worker(new FakeTransport({ delayMs: 60_000 }), 2, 200);
    const company = await createCompany(prisma);
    const { task, project, job } = await createProject(prisma, { ...company, ceoId: company.ceo.id, queue: orchestrator.queue });
    w.start();
    try {
      await waitFor(() => prisma.task.findUniqueOrThrow({ where: { id: task.id } }), (t) => t.status === 'running');
      await prisma.$transaction((tx) => cancelProject(tx, { organizationId: company.organizationId, projectId: project.id, userId: company.userId }));
      const finished = await waitFor(
        () => prisma.project.findUniqueOrThrow({ where: { id: project.id } }),
        (p) => p.status === 'cancelled',
        5_000,
      );
      expect(finished.status).toBe('cancelled');
    } finally {
      await w.stop();
    }
    expect((await prisma.job.findUniqueOrThrow({ where: { id: job.id } })).status).toBe('done');
    expect(await prisma.agentRun.findMany({ where: { projectId: project.id }, select: { status: true, failureCategory: true } })).toEqual([
      { status: 'cancelled', failureCategory: 'cancelled_by_owner' },
    ]);
  });
});

describe('health endpoint', () => {
  it('reports ready while running and 503 once stopping', async () => {
    const { worker: w } = worker();
    const server = await startHealthServer({ worker: w, host: '127.0.0.1', port: 0 });
    const url = `http://127.0.0.1:${server.port}/health`;
    try {
      w.start();
      const ready = await waitFor(() => fetch(url).then((r) => r.status), (status) => status === 200, 5_000);
      expect(ready).toBe(200);
      expect(await (await fetch(url)).json()).toMatchObject({ status: 'ok' });
      expect((await fetch(`http://127.0.0.1:${server.port}/other`)).status).toBe(404);
      await w.stop();
      expect((await fetch(url)).status).toBe(503);
    } finally {
      await server.close();
    }
  });
});
