import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createNotificationListener, createPrismaClient, type NotificationListener } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
let listener: NotificationListener;
const received: Record<string, unknown>[] = [];
/** The listener must keep its connection: notifications written while it reconnects are lost (FLAKE-1). */
let disconnects = 0;

beforeAll(async () => {
  listener = createNotificationListener(TEST_DATABASE_URL, { minBackoffMs: 50, maxBackoffMs: 200 });
  listener.on('notification', (payload) => received.push(JSON.parse(payload) as Record<string, unknown>));
  listener.on('disconnect', () => disconnects++);
  // start() resolves even when the first connect fails (it retries in the background): wait for a confirmed LISTEN
  // before any triggering write, so no notification of this file can be missed.
  const listening = new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('LISTEN was not established within 15 s')), 15_000);
    listener.once('connect', () => {
      clearTimeout(timer);
      resolve();
    });
  });
  await listener.start();
  await listening;
});
afterAll(async () => {
  await listener.close();
  await prisma.$disconnect();
});

/** Polls until `read` returns a value or the deadline passes (notifications arrive asynchronously after commit). */
async function waitFor<T>(read: () => T | undefined, timeoutMs = 15_000): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

const sha = (c: string) => c.repeat(40);

async function graph() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'U', passwordHash: 'x' } });
  const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
  const agent = await prisma.agent.create({ data: { organizationId: organization.id, departmentId: department.id, name: 'BE', role: 'BACKEND' } });
  const version = await prisma.agentConfigVersion.create({
    data: { agentId: agent.id, organizationId: organization.id, version: 1, provider: 'anthropic', model: 'm', systemInstructions: 'x', capabilities: [], createdById: user.id },
  });
  const project = await prisma.project.create({ data: { organizationId: organization.id, name: 'P', brief: 'B', createdById: user.id } });
  const task = await prisma.task.create({
    data: { organizationId: organization.id, projectId: project.id, title: 'Secret title', objective: 'o', assigneeRole: 'BACKEND', outputSchemaId: 'engineer.code_change' },
  });
  const run = await prisma.agentRun.create({
    data: {
      organizationId: organization.id, projectId: project.id, taskId: task.id, agentId: agent.id, agentConfigVersionId: version.id,
      attempt: 1, status: 'running', idempotencyKey: `task:${task.id}`, traceId: 'a'.repeat(32), model: 'm', transport: 'fake',
    },
  });
  const repository = await prisma.repository.create({
    data: { organizationId: organization.id, projectId: project.id, provider: 'local', name: project.id, templateVersion: 1 },
  });
  const pullRequest = await prisma.pullRequest.create({
    data: {
      organizationId: organization.id, projectId: project.id, repositoryId: repository.id, taskId: task.id, runId: run.id, attempt: 1,
      number: 1, branch: 'task/api-1', title: 'Secret title', headSha: sha('a'), baseSha: sha('b'), body: 'Secret body',
      codeChange: { summary: 's', approach: 'a', testsAdded: [], followUps: [] }, phase: 'checks_running',
    },
  });
  return { organization, project, task, run, repository, pullRequest };
}

function checkRun(g: Awaited<ReturnType<typeof graph>>, overrides: Record<string, unknown> = {}) {
  const id = randomUUID();
  return {
    id, organizationId: g.organization.id, projectId: g.project.id, pullRequestId: g.pullRequest.id, runId: g.run.id, headSha: sha('a'),
    step: 'install' as const, status: 'passed' as const, trigger: 'initial', durationMs: 5, exitCode: 0, timeoutSeconds: 300,
    logKey: `org/${g.organization.id}/project/${g.project.id}/check-log/${id}.log`, logSha256: 'c'.repeat(64), logSizeBytes: 3, stepLimitSeconds: 300, summary: 'ok',
    ...overrides,
  };
}

describe('Phase 4 schema', () => {
  it('accepts the new enum values', async () => {
    const g = await graph();
    await expect(
      prisma.task.update({ where: { id: g.task.id }, data: { status: 'blocked', blockedReason: 'dependency_not_runnable_until_phase_5' } }),
    ).resolves.toBeDefined();
    await expect(
      prisma.approval.create({ data: { organizationId: g.organization.id, kind: 'technical_plan', subjectType: 'project', subjectId: g.project.id, projectId: g.project.id, payload: {} } }),
    ).resolves.toBeDefined();
    await expect(
      prisma.agentEvent.create({ data: { organizationId: g.organization.id, runId: g.run.id, traceId: g.run.traceId, type: 'merge.finished' } }),
    ).resolves.toBeDefined();
    await expect(
      prisma.agentRun.update({ where: { id: g.run.id }, data: { failureDetail: 'checks_failed', guardrailReasons: [{ code: 'empty_diff' }], runTimeoutSeconds: 3600 } }),
    ).resolves.toBeDefined();
    await expect(prisma.agentRun.update({ where: { id: g.run.id }, data: { failureDetail: 'nope' } })).rejects.toThrow(/AgentRun_phase4_check/);
    await expect(prisma.agentRun.update({ where: { id: g.run.id }, data: { failureDetail: 'repository_not_adopted' } })).resolves.toBeDefined();
    await expect(prisma.agentRun.update({ where: { id: g.run.id }, data: { failureDetail: 'provider_mismatch' } })).resolves.toBeDefined();
    await expect(
      prisma.repository.update({ where: { id: g.repository.id }, data: { status: 'failed', failureDetail: 'repository_not_adopted' } }),
    ).resolves.toBeDefined();
  });

  it('allows one repository per project and well-formed pull requests only', async () => {
    const g = await graph();
    await expect(
      prisma.repository.create({ data: { organizationId: g.organization.id, projectId: g.project.id, provider: 'local', name: 'x', templateVersion: 1 } }),
    ).rejects.toMatchObject({ code: 'P2002' });
    const base = {
      organizationId: g.organization.id, projectId: g.project.id, repositoryId: g.repository.id, taskId: g.task.id, runId: g.run.id, attempt: 1,
      branch: 'b', title: 't', headSha: sha('a'), baseSha: sha('b'), body: 'x', codeChange: {},
    };
    await expect(prisma.pullRequest.create({ data: { ...base, number: 1 } })).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.pullRequest.create({ data: { ...base, number: 2, headSha: 'nope' } })).rejects.toThrow(/PullRequest_values_check/);
    await expect(prisma.pullRequest.create({ data: { ...base, number: 2, status: 'merged' } })).rejects.toThrow(/PullRequest_values_check/);
    await expect(prisma.pullRequest.create({ data: { ...base, number: 2, phase: 'dancing' } })).rejects.toThrow(/PullRequest_values_check/);
  });

  it('never changes a merged pull request and never reopens a closed one', async () => {
    const g = await graph();
    await prisma.pullRequest.update({ where: { id: g.pullRequest.id }, data: { status: 'closed', closedReason: 'cancelled', closedAt: new Date(), phase: null } });
    await expect(prisma.pullRequest.update({ where: { id: g.pullRequest.id }, data: { status: 'open', closedReason: null, closedAt: null } })).rejects.toThrow(
      /cannot reopen/,
    );
    // A merge that completed before the close is recorded as truth.
    await prisma.pullRequest.update({
      where: { id: g.pullRequest.id },
      data: { status: 'merged', closedReason: null, closedAt: null, mergedSha: sha('d'), mergedAt: new Date() },
    });
    await expect(
      prisma.pullRequest.update({ where: { id: g.pullRequest.id }, data: { status: 'closed', closedReason: 'cancelled', closedAt: new Date(), mergedSha: null, mergedAt: null } }),
    ).rejects.toThrow(/merged pull request cannot change/);
  });

  it('keeps CheckRun rows append-only and well-formed', async () => {
    const g = await graph();
    const row = await prisma.checkRun.create({ data: checkRun(g) });
    await expect(prisma.checkRun.update({ where: { id: row.id }, data: { summary: 'x' } })).rejects.toThrow(/append-only/);
    await expect(prisma.checkRun.delete({ where: { id: row.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe('TRUNCATE "CheckRun"')).rejects.toThrow(/append-only/);
    await expect(prisma.checkRun.create({ data: checkRun(g, { logKey: '../etc/passwd' }) })).rejects.toThrow(/CheckRun_values_check/);
    await expect(prisma.checkRun.create({ data: checkRun(g, { trigger: 'whim' }) })).rejects.toThrow(/CheckRun_values_check/);
    await expect(prisma.checkRun.create({ data: checkRun(g, { logSizeBytes: 262_145 }) })).rejects.toThrow(/CheckRun_values_check/);
    await expect(prisma.checkRun.create({ data: checkRun(g, { timeoutSeconds: 301 }) })).rejects.toThrow(/CheckRun_step_limit_check/);
  });

  it('notifies repository.status, pull_request.status and check_run.created with ids only', async () => {
    const g = await graph();
    const forProject = () => received.filter((event) => event.projectId === g.project.id);
    const repo = await waitFor(() => forProject().find((e) => e.type === 'repository.status'));
    expect(repo).toMatchObject({ organizationId: g.organization.id, repositoryId: g.repository.id, status: 'provisioning' });
    const pr = await waitFor(() => forProject().find((e) => e.type === 'pull_request.status'));
    expect(pr).toMatchObject({ repositoryId: g.repository.id, pullRequestId: g.pullRequest.id, taskId: g.task.id, status: 'open' });
    const checkRunRow = checkRun(g, { status: 'failed' });
    await prisma.checkRun.create({ data: checkRunRow });
    const check = await waitFor(() => forProject().find((e) => e.type === 'check_run.created'));
    expect(check).toEqual({
      v: 1, organizationId: g.organization.id, type: 'check_run.created', projectId: g.project.id, repositoryId: g.repository.id,
      pullRequestId: g.pullRequest.id, taskId: g.task.id, checkRunId: checkRunRow.id, status: 'failed', at: expect.any(String),
    });
    // A phase change notifies too (the merge state follows it).
    await prisma.pullRequest.update({ where: { id: g.pullRequest.id }, data: { phase: 'waiting_for_merge' } });
    expect(await waitFor(() => (forProject().filter((e) => e.type === 'pull_request.status').length >= 2 ? true : undefined))).toBe(true);
    expect(JSON.stringify(received)).not.toMatch(/Secret (title|body)/);
    expect(disconnects, 'the listener lost its connection (notifications in between are lost)').toBe(0);
  });
});
