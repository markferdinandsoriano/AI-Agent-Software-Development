import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { createPrismaClient } from './index.ts';
import { TEST_DATABASE_URL } from './testing.ts';

/** Phase 7 schema (ADR 0018): the dollar-limit migration, provider columns, deferral and the host window table. */
const prisma = createPrismaClient(TEST_DATABASE_URL);
const migrationsDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'prisma', 'migrations');

afterAll(async () => {
  await prisma.$disconnect();
});

async function graph() {
  const suffix = randomUUID();
  const organization = await prisma.organization.create({ data: { name: 'Org', slug: `org-${suffix}` } });
  const user = await prisma.user.create({ data: { email: `u-${suffix}@example.com`, name: 'U', passwordHash: 'x' } });
  const department = await prisma.department.create({ data: { organizationId: organization.id, name: 'D' } });
  const agent = await prisma.agent.create({ data: { organizationId: organization.id, departmentId: department.id, name: 'BA', role: 'BUSINESS_ANALYST' } });
  const version = await prisma.agentConfigVersion.create({
    data: { agentId: agent.id, organizationId: organization.id, version: 1, provider: 'openai', model: 'gpt-5.6-terra', systemInstructions: 'x', capabilities: [], createdById: user.id },
  });
  const project = await prisma.project.create({ data: { organizationId: organization.id, name: 'P', brief: 'B', createdById: user.id } });
  const task = await prisma.task.create({ data: { organizationId: organization.id, projectId: project.id, title: 'T', objective: 'o', assigneeRole: 'BUSINESS_ANALYST' } });
  const runData = (status: 'running' | 'deferred', extra: Record<string, unknown> = {}) => ({
    organizationId: organization.id,
    projectId: project.id,
    taskId: task.id,
    agentId: agent.id,
    agentConfigVersionId: version.id,
    attempt: Math.floor(Math.random() * 1_000_000) + 1,
    status,
    idempotencyKey: `task:${task.id}`,
    traceId: 't'.repeat(32),
    model: 'gpt-5.6-terra',
    transport: 'codex-cli',
    provider: 'openai' as const,
    ...extra,
  });
  return { organization, user, agent, version, project, task, runData };
}

describe('Phase 7 columns and constraints', () => {
  it('stores provider on runs and cost records, and a null (not reported) cost', async () => {
    const g = await graph();
    const run = await prisma.agentRun.create({ data: g.runData('running') });
    expect(run.provider).toBe('openai');
    const record = await prisma.costRecord.create({
      data: {
        organizationId: g.organization.id,
        projectId: g.project.id,
        taskId: g.task.id,
        runId: run.id,
        agentId: g.agent.id,
        agentConfigVersionId: g.version.id,
        provider: 'openai',
        model: 'gpt-5.6-terra',
        transport: 'codex-cli',
        inputTokens: 10,
        outputTokens: 5,
        cacheReadTokens: 2,
        cacheWriteTokens: 0,
        costUsd: null,
        costSource: 'transport_reported',
      },
    });
    expect(record.costUsd).toBeNull();
    expect(record.provider).toBe('openai');
    // Append-only still holds.
    await expect(prisma.$executeRaw`UPDATE "CostRecord" SET "inputTokens" = 0 WHERE id = ${record.id}::uuid`).rejects.toThrow();
  });

  it('requires a deferred run to carry provider_rate_limited, and the window only on deferred runs', async () => {
    const g = await graph();
    await expect(prisma.agentRun.create({ data: g.runData('deferred') })).rejects.toThrow(/AgentRun_phase7_check/);
    const deferred = await prisma.agentRun.create({
      data: g.runData('deferred', { failureCategory: 'provider_rate_limited', deferralWindow: 'five_hour', deferralResetsAt: new Date() }),
    });
    expect(deferred.deferralWindow).toBe('five_hour');
    await expect(prisma.agentRun.create({ data: g.runData('running', { deferralWindow: 'five_hour' }) })).rejects.toThrow(/AgentRun_phase7_check/);
    await expect(
      prisma.agentRun.create({ data: g.runData('deferred', { failureCategory: 'provider_rate_limited', deferralWindow: 'one_day' }) }),
    ).rejects.toThrow(/AgentRun_phase7_check/);
    await expect(prisma.agentRun.create({ data: g.runData('running', { failureCategory: 'provider_rate_limited' }) })).rejects.toThrow(
      /AgentRun_phase7_check/,
    );
  });

  it('accepts the new failure detail, transport and event type', async () => {
    const g = await graph();
    const run = await prisma.agentRun.create({ data: g.runData('running', { failureDetail: 'provider_unsupported_for_purpose' }) });
    await prisma.agentEvent.create({ data: { organizationId: g.organization.id, runId: run.id, traceId: 't'.repeat(32), type: 'run.deferred', payload: {} } });
    await expect(prisma.agentRun.create({ data: g.runData('running', { transport: 'gemini-cli' }) })).rejects.toThrow(/AgentRun_transport_check/);
  });

  it('lets the run after a deferred run reuse its attempt number, but never two live runs (Q-3)', async () => {
    const g = await graph();
    const base = { ...g.runData('running'), attempt: 1 };
    const first = await prisma.agentRun.create({ data: base });
    await expect(prisma.agentRun.create({ data: base })).rejects.toThrow();
    await prisma.agentRun.update({ where: { id: first.id }, data: { status: 'deferred', failureCategory: 'provider_rate_limited' } });
    const next = await prisma.agentRun.create({ data: base });
    expect(next.attempt).toBe(1);
  });

  it('keeps one host-scoped window row per (provider, window) with bounded values (REQ-31)', async () => {
    const base = { utilization: '0.4200', resetsAt: new Date(Date.now() + 3_600_000), source: 'event', observedAt: new Date() };
    const provider = 'anthropic' as const;
    await prisma.providerUsageWindow.deleteMany({ where: { provider } });
    await prisma.providerUsageWindow.create({ data: { ...base, provider, window: 'five_hour', status: 'allowed', cliVersion: '2.1.296' } });
    await expect(prisma.providerUsageWindow.create({ data: { ...base, provider, window: 'five_hour' } })).rejects.toThrow();
    await expect(prisma.providerUsageWindow.create({ data: { ...base, provider, window: 'one_day' } })).rejects.toThrow(/ProviderUsageWindow_values_check/);
    await expect(prisma.providerUsageWindow.create({ data: { ...base, provider, window: 'seven_day', utilization: '-0.1' } })).rejects.toThrow(
      /ProviderUsageWindow_values_check/,
    );
    await expect(prisma.providerUsageWindow.create({ data: { ...base, provider, window: 'seven_day', source: 'probe' } })).rejects.toThrow(
      /ProviderUsageWindow_values_check/,
    );
    await expect(
      prisma.providerUsageWindow.create({ data: { ...base, provider, window: 'seven_day', limitType: 'x'.repeat(41) } }),
    ).rejects.toThrow(/ProviderUsageWindow_values_check/);
    // REAL-1: a window read from the CLI's account query.
    await prisma.providerUsageWindow.create({ data: { ...base, provider, window: 'seven_day', source: 'account' } });
    await prisma.providerUsageWindow.deleteMany({ where: { provider } });
  });

  it('has no dollar-limit columns left (AC-1)', async () => {
    const columns = await prisma.$queryRaw<{ table_name: string; column_name: string }[]>`
      SELECT table_name, column_name FROM information_schema.columns
      WHERE table_schema = 'public' AND column_name = 'dailyCostLimitUsd'`;
    expect(columns).toEqual([]);
    const labels = await prisma.$queryRaw<{ label: string }[]>`
      SELECT e.enumlabel AS label FROM pg_enum e JOIN pg_type t ON t.oid = e.enumtypid WHERE t.typname = 'AgentSuspendedReason'`;
    expect(labels.map((l) => l.label)).toEqual(['max_tokens_per_run']);
  });
});

/**
 * AC-7 / AC-8: the migration itself, on a database migrated to Phase 6 that holds an agent suspended for the daily
 * cost limit and a project paused by the organization limit. Runs in a throwaway `*_p7m_test` database.
 */
describe('Phase 7 migration (AC-7, AC-8)', () => {
  it('lifts daily_cost_limit suspensions with one audit row each, keeps legacy pauses, and drops the columns', async () => {
    const url = new URL(TEST_DATABASE_URL);
    const name = url.pathname.slice(1).replace(/_test$/, '_p7m_test');
    expect(name.endsWith('_test')).toBe(true);
    const adminUrl = new URL(TEST_DATABASE_URL);
    adminUrl.pathname = '/postgres';
    const admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
    await admin.query(`CREATE DATABASE "${name}"`);
    const migratedUrl = new URL(TEST_DATABASE_URL);
    migratedUrl.pathname = `/${name}`;
    const db = new pg.Client({ connectionString: migratedUrl.toString() });
    try {
      await db.connect();
      const all = readdirSync(migrationsDir).filter((entry) => /^\d{14}_/.test(entry)).sort();
      const phase7 = all.filter((entry) => entry.includes('_phase7_'));
      expect(phase7).toHaveLength(4);
      for (const entry of all.filter((e) => !phase7.includes(e))) await db.query(readFileSync(path.join(migrationsDir, entry, 'migration.sql'), 'utf8'));

      const ids = { org: randomUUID(), user: randomUUID(), dept: randomUUID(), suspended: randomUUID(), tokens: randomUUID(), archived: randomUUID(), project: randomUUID() };
      await db.query(`INSERT INTO "Organization" (id, name, slug, "updatedAt", "dailyCostLimitUsd") VALUES ($1, 'O', $2, now(), 10.00)`, [ids.org, `o-${ids.org}`]);
      await db.query(`INSERT INTO "User" (id, email, name, "passwordHash", "updatedAt") VALUES ($1, $2, 'U', 'x', now())`, [ids.user, `${ids.user}@x.test`]);
      await db.query(`INSERT INTO "Department" (id, "organizationId", name, "updatedAt") VALUES ($1, $2, 'D', now())`, [ids.dept, ids.org]);
      await db.query(
        `INSERT INTO "Agent" (id, "organizationId", "departmentId", name, role, enabled, "suspendedAt", "suspendedReason", "archivedAt", "updatedAt")
         VALUES ($1, $3, $4, 'Spender', 'CEO', false, now(), 'daily_cost_limit', NULL, now()),
                ($2, $3, $4, 'Big', 'BUSINESS_ANALYST', false, now(), 'max_tokens_per_run', NULL, now()),
                ($5, $3, $4, 'Retired', 'BUSINESS_ANALYST', false, now(), 'daily_cost_limit', now(), now())`,
        [ids.suspended, ids.tokens, ids.org, ids.dept, ids.archived],
      );
      await db.query(
        `INSERT INTO "AgentConfigVersion" (id, "agentId", "organizationId", version, provider, model, "systemInstructions", capabilities, "dailyCostLimitUsd", "createdById")
         VALUES ($1, $2, $3, 1, 'anthropic', 'claude-haiku-5-5', 'x', '{}', 1.00, $4)`,
        [randomUUID(), ids.suspended, ids.org, ids.user],
      );
      await db.query(
        `INSERT INTO "Project" (id, "organizationId", name, brief, "createdById", status, "pausedAt", "pausedReason", "updatedAt")
         VALUES ($1, $2, 'P', 'B', $3, 'paused', now(), 'org_budget_exceeded', now())`,
        [ids.project, ids.org, ids.user],
      );

      for (const entry of phase7) await db.query(readFileSync(path.join(migrationsDir, entry, 'migration.sql'), 'utf8'));

      const agents = await db.query<{ id: string; enabled: boolean; suspendedAt: Date | null; suspendedReason: string | null }>(
        `SELECT id, enabled, "suspendedAt", "suspendedReason"::text AS "suspendedReason" FROM "Agent" ORDER BY name`,
      );
      expect(agents.rows.find((a) => a.id === ids.suspended)).toMatchObject({ enabled: true, suspendedAt: null, suspendedReason: null });
      // A tokens-per-run suspension is untouched (REQ-5).
      expect(agents.rows.find((a) => a.id === ids.tokens)).toMatchObject({ enabled: false, suspendedReason: 'max_tokens_per_run' });
      // S3: an archived agent only loses its suspension fields: it stays disabled and gets no audit row.
      expect(agents.rows.find((a) => a.id === ids.archived)).toMatchObject({ enabled: false, suspendedAt: null, suspendedReason: null });

      const audit = await db.query<{ id: string; actorUserId: string | null; action: string; targetId: string; metadata: Record<string, unknown> }>(
        `SELECT id, "actorUserId", action, "targetId", metadata FROM "AuditLog"`,
      );
      expect(audit.rows).toHaveLength(1);
      expect(audit.rows[0]).toMatchObject({ actorUserId: null, action: 'agent.updated', targetId: ids.suspended });
      expect(audit.rows[0]?.metadata).toMatchObject({ reason: 'dollar_limits_removed', enabled: true, name: 'Spender', changedFields: ['enabled', 'suspended'] });
      // A UUIDv7 (version nibble 7, RFC 4122 variant) so audit pages keep their order.
      expect(audit.rows[0]?.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);

      // Q4 default: the legacy pause stays.
      const project = await db.query<{ status: string; pausedReason: string }>(`SELECT status::text, "pausedReason"::text AS "pausedReason" FROM "Project" WHERE id = $1`, [ids.project]);
      expect(project.rows[0]).toEqual({ status: 'paused', pausedReason: 'org_budget_exceeded' });

      const columns = await db.query(`SELECT 1 FROM information_schema.columns WHERE table_schema = 'public' AND column_name = 'dailyCostLimitUsd'`);
      expect(columns.rowCount).toBe(0);
    } finally {
      await db.end().catch(() => undefined);
      await admin.query(`DROP DATABASE IF EXISTS "${name}"`);
      await admin.end();
    }
  });
});
