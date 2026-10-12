import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it } from 'vitest';
import { createNotificationListener, type NotificationListener } from './index.ts';
import { createPrismaClient } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
let listener: NotificationListener;
const received: string[] = [];
/** The shared listener must keep its connection: notifications written while it reconnects are lost. */
let disconnects = 0;

/** The same URL with a unique `application_name`, so a test can find (and terminate) exactly its own connection. */
function urlNamed(applicationName: string): string {
  const url = new URL(TEST_DATABASE_URL);
  url.searchParams.set('application_name', applicationName);
  return url.toString();
}

/** Resolves on the listener's next confirmed LISTEN: start() resolves even when the first connect fails. */
function nextConnect(target: NotificationListener, timeoutMs = 15_000): Promise<{ reconnect: boolean }> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`LISTEN was not established within ${timeoutMs} ms`)), timeoutMs);
    target.once('connect', (info) => {
      clearTimeout(timer);
      resolve(info);
    });
  });
}

beforeAll(async () => {
  listener = createNotificationListener(TEST_DATABASE_URL, { minBackoffMs: 50, maxBackoffMs: 200 });
  listener.on('notification', (payload) => received.push(payload));
  listener.on('disconnect', () => disconnects++);
  // Wait for a confirmed LISTEN before any triggering write, so no notification of this file can be missed.
  const listening = nextConnect(listener);
  await listener.start();
  await listening;
});
afterEach(() => {
  expect(disconnects, 'the shared listener lost its connection (notifications in between are lost)').toBe(0);
});
afterAll(async () => {
  await listener.close();
  await prisma.$disconnect();
});

async function waitFor<T>(read: () => T | undefined, timeoutMs = 15_000): Promise<T | undefined> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = read();
    if (value !== undefined || Date.now() > deadline) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
}

async function createProject() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'U', passwordHash: 'x' } });
  const project = await prisma.project.create({
    data: { organizationId: organization.id, name: 'P', brief: 'Secret brief', createdById: user.id },
  });
  return { organization, project };
}

function eventsFor(projectId: string) {
  return received.map((raw) => JSON.parse(raw) as Record<string, unknown>).filter((event) => event.projectId === projectId);
}

describe('createNotificationListener', () => {
  it('delivers a committed status change with ids and status only', async () => {
    const { organization, project } = await createProject();
    await prisma.project.update({ where: { id: project.id }, data: { status: 'paused' } });
    const event = await waitFor(() => eventsFor(project.id).find((e) => e.status === 'paused'));
    expect(event).toEqual({
      v: 1,
      organizationId: organization.id,
      type: 'project.status',
      projectId: project.id,
      status: 'paused',
      at: expect.stringMatching(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/),
    });
    expect(received.join('')).not.toContain('Secret brief');
  });

  it('delivers nothing for a rolled-back transaction, and only after commit', async () => {
    const { project } = await createProject();
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.project.update({ where: { id: project.id }, data: { status: 'cancelled' } });
        throw new Error('roll back');
      }),
    ).rejects.toThrow('roll back');

    let seenBeforeCommit = false;
    await prisma.$transaction(async (tx) => {
      await tx.project.update({ where: { id: project.id }, data: { status: 'paused' } });
      await new Promise((resolve) => setTimeout(resolve, 200));
      seenBeforeCommit = eventsFor(project.id).some((e) => e.status === 'paused');
    });
    expect(seenBeforeCommit).toBe(false);
    expect(await waitFor(() => eventsFor(project.id).find((e) => e.status === 'paused'))).toBeDefined();
    expect(eventsFor(project.id).some((e) => e.status === 'cancelled')).toBe(false);
  });

  it('does not notify when an update leaves the status unchanged', async () => {
    const { project } = await createProject();
    await prisma.project.update({ where: { id: project.id }, data: { status: 'active', name: 'Renamed' } });
    await prisma.project.update({ where: { id: project.id }, data: { status: 'completed' } });
    await waitFor(() => eventsFor(project.id).find((e) => e.status === 'completed'));
    // The insert (active) and the change to completed; the no-op update emitted nothing.
    expect(eventsFor(project.id).map((e) => e.status)).toEqual(['active', 'completed']);
  });

  it('emits task, run, cost, approval and agent events', async () => {
    const { organization, project } = await createProject();
    const user = await prisma.user.findFirstOrThrow({ where: { projectsCreated: { some: { id: project.id } } } });
    const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
    const agent = await prisma.agent.create({ data: { organizationId: organization.id, departmentId: department.id, name: 'A', role: 'CEO' } });
    const version = await prisma.agentConfigVersion.create({
      data: { agentId: agent.id, organizationId: organization.id, version: 1, provider: 'anthropic', model: 'm', systemInstructions: 'x', capabilities: [], createdById: user.id },
    });
    const task = await prisma.task.create({
      data: { organizationId: organization.id, projectId: project.id, title: 't', objective: 'o', assigneeRole: 'CEO', assigneeAgentId: agent.id },
    });
    const run = await prisma.agentRun.create({
      data: {
        organizationId: organization.id, projectId: project.id, taskId: task.id, agentId: agent.id, agentConfigVersionId: version.id,
        attempt: 1, status: 'running', idempotencyKey: `task:${task.id}`, traceId: 'a'.repeat(32), model: 'm', transport: 'fake',
      },
    });
    await prisma.costRecord.create({
      data: {
        organizationId: organization.id, projectId: project.id, taskId: task.id, runId: run.id, agentId: agent.id, agentConfigVersionId: version.id,
        model: 'm', transport: 'fake', inputTokens: 1, outputTokens: 1, cacheReadTokens: 0, cacheWriteTokens: 0, costUsd: '0.1', costSource: 'transport_reported',
      },
    });
    const approval = await prisma.approval.create({
      data: { organizationId: organization.id, kind: 'project_plan', subjectType: 'project', subjectId: project.id, projectId: project.id, payload: { summary: 'Secret plan' } },
    });
    await prisma.agent.update({ where: { id: agent.id }, data: { enabled: false, suspendedAt: new Date(), suspendedReason: 'max_tokens_per_run' } });
    await prisma.agent.update({ where: { id: agent.id }, data: { name: 'Renamed' } });

    const agentEvent = await waitFor(() =>
      received.map((raw) => JSON.parse(raw) as Record<string, unknown>).find((e) => e.type === 'agent.status' && e.agentId === agent.id),
    );
    expect(agentEvent).toMatchObject({ organizationId: organization.id, status: 'suspended' });
    const types = eventsFor(project.id).map((e) => [e.type, e.status ?? null]);
    expect(types).toEqual(
      expect.arrayContaining([
        ['task.status', 'pending'],
        ['run.status', 'running'],
        ['run.cost', null],
        ['approval.status', 'pending'],
      ]),
    );
    expect(eventsFor(project.id).find((e) => e.type === 'approval.status')).toMatchObject({ approvalId: approval.id });
    expect(eventsFor(project.id).find((e) => e.type === 'run.cost')).toMatchObject({ runId: run.id, taskId: task.id, agentId: agent.id });
    expect(received.join('')).not.toContain('Secret plan');
    expect(received.filter((raw) => raw.includes(agent.id) && raw.includes('agent.status'))).toHaveLength(1);
  });

  it('treats a failed liveness probe as a lost connection and reconnects (perf F3)', async () => {
    const probing = createNotificationListener(TEST_DATABASE_URL, {
      minBackoffMs: 20,
      probeIntervalMs: 50,
      // Fails on the server while the socket stays open: stands in for a half-open connection.
      probeSql: 'SELECT 1/0',
    });
    let disconnects = 0;
    let reconnects = 0;
    probing.on('disconnect', () => disconnects++);
    probing.on('connect', ({ reconnect }) => {
      if (reconnect) reconnects++;
    });
    await probing.start();
    try {
      expect(await waitFor(() => (disconnects > 0 && reconnects > 0 ? true : undefined), 3_000)).toBe(true);
    } finally {
      await probing.close();
    }
  });

  it('reconnects after the connection is killed and reports it', async () => {
    // Its own listener, terminated by its unique application_name: a server-wide kill of every `LISTEN` connection
    // also cut the listeners of test files running in parallel (and of other suites on the same server), which then
    // missed the notifications written while they reconnected (FLAKE-1).
    const applicationName = `aico_listen_test_${randomUUID().replaceAll('-', '')}`;
    const own = createNotificationListener(urlNamed(applicationName), { minBackoffMs: 50, maxBackoffMs: 200 });
    const ownReceived: string[] = [];
    own.on('notification', (payload) => ownReceived.push(payload));
    let reconnects = 0;
    own.on('connect', ({ reconnect }) => {
      if (reconnect) reconnects++;
    });
    try {
      const listening = nextConnect(own);
      await own.start();
      await listening;
      const admin = new pg.Client({ connectionString: TEST_DATABASE_URL });
      await admin.connect();
      try {
        const killed = await admin.query(
          'SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE application_name = $1 AND datname = current_database() AND pid <> pg_backend_pid()',
          [applicationName],
        );
        expect(killed.rowCount).toBe(1);
      } finally {
        await admin.end();
      }
      expect(await waitFor(() => (reconnects > 0 && own.connected ? true : undefined), 5_000)).toBe(true);
      const { project } = await createProject();
      await prisma.project.update({ where: { id: project.id }, data: { status: 'paused' } });
      const paused = () => ownReceived.map((raw) => JSON.parse(raw) as Record<string, unknown>).find((e) => e.projectId === project.id && e.status === 'paused');
      expect(await waitFor(paused)).toBeDefined();
    } finally {
      await own.close();
    }
  });

  it('notifies artifact.created with ids only, after commit (Phase 3)', async () => {
    const { organization, project } = await createProject();
    const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
    const agent = await prisma.agent.create({ data: { organizationId: organization.id, departmentId: department.id, name: 'BA', role: 'BUSINESS_ANALYST' } });
    const user = await prisma.user.findFirstOrThrow({ where: { projectsCreated: { some: { id: project.id } } } });
    const version = await prisma.agentConfigVersion.create({
      data: { agentId: agent.id, organizationId: organization.id, version: 1, provider: 'anthropic', model: 'm', systemInstructions: 'x', capabilities: [], createdById: user.id },
    });
    const task = await prisma.task.create({
      data: { organizationId: organization.id, projectId: project.id, title: 'Secret title', objective: 'o', assigneeRole: 'BUSINESS_ANALYST' },
    });
    const run = await prisma.agentRun.create({
      data: {
        organizationId: organization.id, projectId: project.id, taskId: task.id, agentId: agent.id, agentConfigVersionId: version.id,
        attempt: 1, status: 'running', idempotencyKey: `task:${task.id}`, traceId: 'a'.repeat(32), model: 'm', transport: 'fake',
      },
    });
    const id = randomUUID();
    await prisma.artifact.create({
      data: {
        id, organizationId: organization.id, projectId: project.id, taskId: task.id, runId: run.id, kind: 'requirements',
        schemaId: 'business_analyst.requirements', schemaVersion: 2, version: 1, title: 'Secret title',
        storageKey: `org/${organization.id}/project/${project.id}/artifact/${id}.json`, sha256: 'a'.repeat(64), sizeBytes: 1, createdByAgentId: agent.id,
      },
    });
    const event = await waitFor(() => eventsFor(project.id).find((e) => e.type === 'artifact.created'));
    expect(event).toEqual({
      v: 1,
      organizationId: organization.id,
      type: 'artifact.created',
      projectId: project.id,
      taskId: task.id,
      artifactId: id,
      at: expect.any(String),
    });
    expect(received.join('')).not.toContain('Secret title');
  });
});
