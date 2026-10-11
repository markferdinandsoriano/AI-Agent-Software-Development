import { randomUUID } from 'node:crypto';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from './index.ts';
import { resetDatabase, TEST_DATABASE_URL } from './testing.ts';

const prisma = createPrismaClient(TEST_DATABASE_URL);
afterAll(() => prisma.$disconnect());

async function createOrgAndUser() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({
    data: { email: `user-${suffix}@example.com`, name: 'User', passwordHash: 'x' },
  });
  return { organization, user };
}

async function createRunGraph() {
  const { organization, user } = await createOrgAndUser();
  const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
  const agent = await prisma.agent.create({
    data: { organizationId: organization.id, departmentId: department.id, name: 'CEO', role: 'CEO' },
  });
  const version = await prisma.agentConfigVersion.create({
    data: {
      agentId: agent.id,
      organizationId: organization.id,
      version: 1,
      provider: 'anthropic',
      model: 'claude-haiku-5-5',
      systemInstructions: 'x',
      capabilities: [],
      createdById: user.id,
    },
  });
  const project = await prisma.project.create({
    data: { organizationId: organization.id, name: 'P', brief: 'B', createdById: user.id },
  });
  const task = await prisma.task.create({
    data: {
      organizationId: organization.id,
      projectId: project.id,
      title: 'P',
      objective: 'B',
      assigneeRole: 'CEO',
      assigneeAgentId: agent.id,
      outputSchemaId: 'ceo.delegation',
    },
  });
  const run = await prisma.agentRun.create({
    data: {
      organizationId: organization.id,
      projectId: project.id,
      taskId: task.id,
      agentId: agent.id,
      agentConfigVersionId: version.id,
      attempt: 1,
      status: 'running',
      idempotencyKey: `task:${task.id}`,
      traceId: 'a'.repeat(32),
      model: 'claude-haiku-5-5',
      transport: 'fake',
    },
  });
  return { organization, user, agent, version, project, task, run };
}

describe('database integrity', () => {
  it('rejects updates and deletes on AuditLog', async () => {
    const { organization } = await createOrgAndUser();
    const entry = await prisma.auditLog.create({
      data: { organizationId: organization.id, action: 'test', targetType: 'organization' },
    });
    await expect(prisma.auditLog.update({ where: { id: entry.id }, data: { action: 'x' } })).rejects.toThrow(
      /append-only/,
    );
    await expect(prisma.auditLog.delete({ where: { id: entry.id } })).rejects.toThrow(/append-only/);
  });

  it('rejects non-lowercase user emails', async () => {
    await expect(
      prisma.user.create({ data: { email: `Upper-${randomUUID()}@Example.com`, name: 'U', passwordHash: 'x' } }),
    ).rejects.toThrow(/User_email_lowercase/);
  });

  it('rejects a department that is its own parent', async () => {
    const { organization } = await createOrgAndUser();
    const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'A' } });
    await expect(
      prisma.department.update({ where: { id: department.id }, data: { parentDepartmentId: department.id } }),
    ).rejects.toThrow(/Department_not_own_parent/);
  });

  it('enforces unique version numbers per agent', async () => {
    const { organization, user } = await createOrgAndUser();
    const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
    const agent = await prisma.agent.create({
      data: { organizationId: organization.id, departmentId: department.id, name: 'CEO', role: 'CEO' },
    });
    const version = {
      agentId: agent.id,
      organizationId: organization.id,
      version: 1,
      provider: 'anthropic' as const,
      model: 'claude-sonnet-5-5',
      systemInstructions: 'x',
      capabilities: [],
      createdById: user.id,
    };
    await prisma.agentConfigVersion.create({ data: version });
    await expect(prisma.agentConfigVersion.create({ data: version })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('requires a blocked reason exactly when blocked, allowing plan_rejected only on cancelled tasks', async () => {
    const { task } = await createRunGraph();
    const set = (status: 'blocked' | 'cancelled' | 'pending', blockedReason: 'plan_rejected' | 'budget_exceeded' | null) =>
      prisma.task.update({ where: { id: task.id }, data: { status, blockedReason } });
    await expect(set('cancelled', 'plan_rejected')).resolves.toBeDefined();
    await expect(set('cancelled', null)).resolves.toBeDefined();
    await expect(set('blocked', 'budget_exceeded')).resolves.toBeDefined();
    await expect(set('blocked', 'plan_rejected')).rejects.toThrow(/Task_blocked_reason_check/);
    await expect(set('cancelled', 'budget_exceeded')).rejects.toThrow(/Task_blocked_reason_check/);
    await expect(set('blocked', null)).rejects.toThrow(/Task_blocked_reason_check/);
    await expect(set('pending', 'budget_exceeded')).rejects.toThrow(/Task_blocked_reason_check/);
  });

  it('allows at most one pending approval per subject and kind', async () => {
    const { organization, project } = await createRunGraph();
    const approval = { organizationId: organization.id, kind: 'project_plan' as const, subjectType: 'project' as const, subjectId: project.id, projectId: project.id, payload: {} };
    const first = await prisma.approval.create({ data: approval });
    await expect(prisma.approval.create({ data: approval })).rejects.toMatchObject({ code: 'P2002' });
    await prisma.approval.update({ where: { id: first.id }, data: { status: 'rejected' } });
    await expect(prisma.approval.create({ data: approval })).resolves.toBeDefined();
  });

  it('keeps Artifact rows append-only, unique per task version and well-formed (Phase 3)', async () => {
    const { organization, agent, project, task, run } = await createRunGraph();
    const row = (version: number, overrides: Record<string, unknown> = {}) => ({
      id: randomUUID(),
      organizationId: organization.id,
      projectId: project.id,
      taskId: task.id,
      runId: run.id,
      kind: 'requirements' as const,
      schemaId: 'business_analyst.requirements',
      schemaVersion: 2,
      version,
      title: 'Requirements',
      storageKey: `org/${organization.id}/project/${project.id}/artifact/${randomUUID()}.json`,
      sha256: 'a'.repeat(64),
      sizeBytes: 10,
      createdByAgentId: agent.id,
      ...overrides,
    });
    const artifact = await prisma.artifact.create({ data: row(1) });
    await expect(prisma.artifact.update({ where: { id: artifact.id }, data: { title: 'x' } })).rejects.toThrow(/append-only/);
    await expect(prisma.artifact.delete({ where: { id: artifact.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe('TRUNCATE "Artifact"')).rejects.toThrow(/append-only/);
    await expect(prisma.artifact.create({ data: row(1) })).rejects.toMatchObject({ code: 'P2002' });
    await expect(prisma.artifact.create({ data: row(2, { sha256: 'not-a-hash' }) })).rejects.toThrow(/Artifact_values_check/);
    await expect(prisma.artifact.create({ data: row(0) })).rejects.toThrow(/Artifact_values_check/);
    await expect(prisma.artifact.create({ data: row(2) })).resolves.toBeDefined();
  });

  it('accepts the Phase 3 vocabulary: phase 4/5 reasons, storage_error, artifact.created, estimates', async () => {
    const { organization, task, run } = await createRunGraph();
    await expect(
      prisma.task.update({ where: { id: task.id }, data: { status: 'blocked', blockedReason: 'role_not_runnable_until_phase_5', estimate: 'xl', traceIds: ['ST-1'] } }),
    ).resolves.toMatchObject({ traceIds: ['ST-1'], artifactInputIds: [] });
    await expect(prisma.task.update({ where: { id: task.id }, data: { estimate: 'huge' } })).rejects.toThrow(/Task_estimate_check/);
    await expect(prisma.agentRun.update({ where: { id: run.id }, data: { failureCategory: 'storage_error' } })).resolves.toBeDefined();
    await expect(
      prisma.agentEvent.create({ data: { organizationId: organization.id, runId: run.id, traceId: run.traceId, type: 'artifact.created' } }),
    ).resolves.toBeDefined();
  });

  it('rejects TRUNCATE on AuditLog', async () => {
    await expect(prisma.$executeRawUnsafe('TRUNCATE "AuditLog"')).rejects.toThrow(/append-only/);
  });

  it('rejects non-lowercase invitation emails', async () => {
    const { organization, user } = await createOrgAndUser();
    await expect(
      prisma.invitation.create({
        data: {
          organizationId: organization.id,
          email: `Upper-${randomUUID()}@Example.com`,
          role: 'VIEWER',
          tokenHash: randomUUID(),
          invitedById: user.id,
          expiresAt: new Date(Date.now() + 60_000),
        },
      }),
    ).rejects.toThrow(/Invitation_email_lowercase/);
  });

  it('rejects UPDATE, DELETE and TRUNCATE on AgentEvent and CostRecord', async () => {
    const { run } = await createRunGraph();
    const event = await prisma.agentEvent.create({
      data: { organizationId: run.organizationId, runId: run.id, traceId: 'a'.repeat(32), type: 'run.started', payload: {} },
    });
    const cost = await prisma.costRecord.create({
      data: {
        organizationId: run.organizationId,
        projectId: run.projectId,
        taskId: run.taskId,
        runId: run.id,
        agentId: run.agentId,
        agentConfigVersionId: run.agentConfigVersionId,
        model: 'claude-haiku-5-5',
        transport: 'fake',
        inputTokens: 1,
        outputTokens: 1,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: '0.000100',
        costSource: 'transport_reported',
      },
    });
    await expect(prisma.agentEvent.update({ where: { id: event.id }, data: { type: 'x' } })).rejects.toThrow(/append-only/);
    await expect(prisma.agentEvent.delete({ where: { id: event.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.costRecord.update({ where: { id: cost.id }, data: { inputTokens: 2 } })).rejects.toThrow(
      /append-only/,
    );
    await expect(prisma.costRecord.delete({ where: { id: cost.id } })).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe('TRUNCATE "AgentEvent"')).rejects.toThrow(/append-only/);
    await expect(prisma.$executeRawUnsafe('TRUNCATE "CostRecord"')).rejects.toThrow(/append-only/);
  });

  it('rejects unknown event types and transports, and a task depending on itself', async () => {
    const { run } = await createRunGraph();
    await expect(
      prisma.agentEvent.create({
        data: { organizationId: run.organizationId, runId: run.id, traceId: 't', type: 'made.up', payload: {} },
      }),
    ).rejects.toThrow(/AgentEvent_type_check/);
    await expect(
      prisma.taskDependency.create({
        data: { organizationId: run.organizationId, taskId: run.taskId, dependsOnTaskId: run.taskId },
      }),
    ).rejects.toThrow(/TaskDependency_not_self/);
  });

  it('enforces one job per idempotency key and one run per task attempt', async () => {
    const { run } = await createRunGraph();
    const job = {
      organizationId: run.organizationId,
      kind: 'run_task' as const,
      payload: { taskId: run.taskId },
      idempotencyKey: `task:${run.taskId}`,
    };
    await prisma.job.create({ data: job });
    await expect(prisma.job.create({ data: job })).rejects.toMatchObject({ code: 'P2002' });
    const { id: _id, createdAt: _c, updatedAt: _u, guardrailReasons: _g, ...copy } = run;
    await expect(prisma.agentRun.create({ data: copy })).rejects.toMatchObject({ code: 'P2002' });
  });

  it('stores client-written timestamps at the correct instant, whatever the server time zone', async () => {
    await prisma.$executeRawUnsafe("ALTER DATABASE ai_company_test SET timezone TO 'Asia/Manila'").catch(() => undefined);
    const fresh = createPrismaClient(TEST_DATABASE_URL);
    try {
      const { organization } = await createOrgAndUser();
      const written = new Date();
      const row = await fresh.auditLog.create({
        data: { organizationId: organization.id, action: 'tz', targetType: 'organization', createdAt: written },
      });
      const [db] = await fresh.$queryRaw<{ drift: number }[]>`
        SELECT abs(extract(epoch FROM ("createdAt" - now())))::float AS drift FROM "AuditLog" WHERE id = ${row.id}::uuid`;
      expect(db!.drift).toBeLessThan(60);
    } finally {
      await fresh.$disconnect();
    }
  });

  it('honours a configured pool size', async () => {
    const small = createPrismaClient(TEST_DATABASE_URL, { poolSize: 1 });
    try {
      // With one connection, two concurrent sleeps run one after the other.
      const started = Date.now();
      await Promise.all([small.$queryRaw`SELECT pg_sleep(0.3)::text`, small.$queryRaw`SELECT pg_sleep(0.3)::text`]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(550);
    } finally {
      await small.$disconnect();
    }
  });

  it('refuses to reset a non-test database', async () => {
    await expect(resetDatabase('postgresql://postgres:postgres@127.0.0.1:54329/ai_company')).rejects.toThrow(
      /Refusing to reset database "ai_company"/,
    );
  });
});
