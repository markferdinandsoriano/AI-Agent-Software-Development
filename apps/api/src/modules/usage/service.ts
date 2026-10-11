import { Prisma, type PrismaClient } from '@aico/database';
import {
  MODEL_PROVIDERS,
  type ModelProvider,
  type ModelTransportName,
  providerExhaustion,
  type SubscriptionCard,
  type UsageQuery,
  type UsageResponse,
  type UsageSubscriptionsResponse,
  type UsageTotals,
  type UsageWindow,
  type UsageWindowSource,
} from '@aico/shared';
import type { OrgContext } from '../../plugins/auth.ts';

interface GroupRow {
  projectId: string;
  agentId: string;
  provider: ModelProvider;
  model: string;
  costUsd: string | null;
  calls: number;
  reportedCalls: number;
  inputTokens: string;
  outputTokens: string;
  cacheReadTokens: string;
  cacheWriteTokens: string;
  runCount: number;
}

interface Accumulator {
  costUsd: Prisma.Decimal;
  calls: number;
  reportedCalls: number;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  runCount: number;
}

const empty = (): Accumulator => ({
  costUsd: new Prisma.Decimal(0),
  calls: 0,
  reportedCalls: 0,
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  runCount: 0,
});

function add(acc: Accumulator, row: GroupRow): void {
  if (row.costUsd !== null) acc.costUsd = acc.costUsd.plus(row.costUsd);
  acc.calls += row.calls;
  acc.reportedCalls += row.reportedCalls;
  acc.inputTokens += Number(row.inputTokens);
  acc.outputTokens += Number(row.outputTokens);
  acc.cacheReadTokens += Number(row.cacheReadTokens);
  acc.cacheWriteTokens += Number(row.cacheWriteTokens);
  acc.runCount += row.runCount;
}

/**
 * REQ-37: the API-equivalent cost is the sum of the calls that reported one, null when none did (Codex reports none),
 * and partial when some did and others didn't.
 */
function toTotals(acc: Accumulator): UsageTotals {
  return {
    apiEquivalentCostUsd: acc.reportedCalls > 0 ? acc.costUsd.toFixed(6) : null,
    costPartial: acc.reportedCalls > 0 && acc.reportedCalls < acc.calls,
    inputTokens: acc.inputTokens,
    outputTokens: acc.outputTokens,
    cacheReadTokens: acc.cacheReadTokens,
    cacheWriteTokens: acc.cacheWriteTokens,
    totalTokens: acc.inputTokens + acc.outputTokens + acc.cacheReadTokens + acc.cacheWriteTokens,
    runCount: acc.runCount,
  };
}

function groupBy<K extends string>(rows: GroupRow[], key: (row: GroupRow) => K): Map<K, Accumulator> {
  const groups = new Map<K, Accumulator>();
  for (const row of rows) {
    const k = key(row);
    const acc = groups.get(k) ?? empty();
    add(acc, row);
    groups.set(k, acc);
  }
  return groups;
}

/** REQ-37: by total tokens, descending, then by name. Never by cost. */
const byTokensDesc = (name: (row: never) => string) => (a: UsageTotals, b: UsageTotals) =>
  b.totalTokens - a.totalTokens || name(a as never).localeCompare(name(b as never));

/**
 * GET /usage (REQ-24, REQ-37). Tokens and API-equivalent cost from CostRecord and run counts from AgentRun (runs started
 * in the range), both grouped by (project, agent, provider, model); every breakdown is summed from the merged rows, so
 * all reconcile exactly to the totals. Department is the agent's current department (A-16). "Today" is the UTC day by
 * the database clock; 30d starts at 00:00 UTC 29 days before today. Phase 7: no limits block (dollar limits removed).
 */
export async function getUsage(prisma: PrismaClient, ctx: OrgContext, query: UsageQuery): Promise<UsageResponse> {
  const [bounds] = await prisma.$queryRaw<{ from: Date; now: Date }[]>`
    SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - ${query.range === '30d' ? 29 : 0} * interval '1 day' AS "from",
           now() AS now`;
  if (!bounds) throw new Error('No database clock');
  // Two hash aggregates instead of COUNT(DISTINCT "runId"), which sorted every cost row and spilled to disk at
  // default work_mem on large organizations (perf F1).
  const [costRows, runRows] = await Promise.all([
    prisma.$queryRaw<Omit<GroupRow, 'runCount'>[]>`
      SELECT "projectId", "agentId", provider::text AS provider, model,
             SUM("costUsd")::text AS "costUsd",
             COUNT(*)::int AS calls,
             COUNT("costUsd")::int AS "reportedCalls",
             SUM("inputTokens")::text AS "inputTokens",
             SUM("outputTokens")::text AS "outputTokens",
             SUM("cacheReadTokens")::text AS "cacheReadTokens",
             SUM("cacheWriteTokens")::text AS "cacheWriteTokens"
      FROM "CostRecord"
      WHERE "organizationId" = ${ctx.organizationId}::uuid AND "createdAt" >= ${bounds.from}
      GROUP BY "projectId", "agentId", provider, model`,
    prisma.$queryRaw<{ projectId: string; agentId: string; provider: ModelProvider; model: string; transport: ModelTransportName; runCount: number }[]>`
      SELECT "projectId", "agentId", provider::text AS provider, model, transport, COUNT(*)::int AS "runCount"
      FROM "AgentRun"
      WHERE "organizationId" = ${ctx.organizationId}::uuid AND "createdAt" >= ${bounds.from}
      GROUP BY "projectId", "agentId", provider, model, transport`,
  ]);
  // Merge on (project, agent, provider, model): every run has exactly one of each, so per-breakdown run counts add up.
  const merged = new Map<string, GroupRow>();
  const keyOf = (row: { projectId: string; agentId: string; provider: string; model: string }) => `${row.projectId}|${row.agentId}|${row.provider}|${row.model}`;
  for (const row of costRows) merged.set(keyOf(row), { ...row, runCount: 0 });
  for (const row of runRows) {
    const existing = merged.get(keyOf(row));
    if (existing) existing.runCount += row.runCount;
    else
      merged.set(keyOf(row), {
        projectId: row.projectId,
        agentId: row.agentId,
        provider: row.provider,
        model: row.model,
        costUsd: null,
        calls: 0,
        reportedCalls: 0,
        inputTokens: '0',
        outputTokens: '0',
        cacheReadTokens: '0',
        cacheWriteTokens: '0',
        runCount: row.runCount,
      });
  }
  const rows = [...merged.values()];

  const agents = await prisma.agent.findMany({
    where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((r) => r.agentId))] } },
    select: { id: true, name: true, role: true, departmentId: true, archivedAt: true },
  });
  const [projects, departments] = await Promise.all([
    prisma.project.findMany({
      where: { organizationId: ctx.organizationId, id: { in: [...new Set(rows.map((r) => r.projectId))] } },
      select: { id: true, name: true },
    }),
    prisma.department.findMany({
      where: { organizationId: ctx.organizationId, id: { in: [...new Set(agents.map((a) => a.departmentId))] } },
      select: { id: true, name: true },
    }),
  ]);
  const agentById = new Map(agents.map((agent) => [agent.id, agent]));
  const projectName = new Map(projects.map((p) => [p.id, p.name]));
  const departmentName = new Map(departments.map((d) => [d.id, d.name]));

  const total = empty();
  for (const row of rows) add(total, row);

  const byProject = [...groupBy(rows, (r) => r.projectId)].map(([projectId, acc]) => ({ projectId, name: projectName.get(projectId) ?? '', ...toTotals(acc) }));
  const byAgent = [...groupBy(rows, (r) => r.agentId)].map(([agentId, acc]) => {
    const agent = agentById.get(agentId);
    if (!agent) throw new Error(`Cost record agent ${agentId} is not in the organization`);
    return { agentId, name: agent.name, role: agent.role, archived: agent.archivedAt !== null, ...toTotals(acc) };
  });
  const byDepartment = [...groupBy(rows, (r) => agentById.get(r.agentId)?.departmentId ?? '')].map(([departmentId, acc]) => ({
    departmentId,
    name: departmentName.get(departmentId) ?? '',
    ...toTotals(acc),
  }));
  const byProvider = [...groupBy(rows, (r) => r.provider)].map(([provider, acc]) => ({ provider, ...toTotals(acc) }));
  const byModel = [...groupBy(rows, (r) => `${r.provider}|${r.model}` as const)].map(([key, acc]) => {
    const [provider, ...model] = key.split('|');
    return { provider: provider as ModelProvider, model: model.join('|'), ...toTotals(acc) };
  });

  return {
    range: query.range,
    from: bounds.from.toISOString(),
    to: bounds.now.toISOString(),
    totals: toTotals(total),
    byProject: byProject.sort(byTokensDesc((r: { name: string }) => r.name)),
    byAgent: byAgent.sort(byTokensDesc((r: { name: string }) => r.name)),
    byDepartment: byDepartment.sort(byTokensDesc((r: { name: string }) => r.name)),
    byProvider: byProvider.sort(byTokensDesc((r: { provider: string }) => r.provider)),
    byModel: byModel.sort(byTokensDesc((r: { provider: string; model: string }) => `${r.provider}|${r.model}`)),
    transports: [...new Set(runRows.map((r) => r.transport))].sort(),
  };
}

interface WindowRow {
  provider: ModelProvider;
  window: UsageWindow;
  utilization: Prisma.Decimal;
  resetsAt: Date;
  status: string | null;
  limited: boolean;
  limitType: string | null;
  source: UsageWindowSource;
  observedAt: Date;
  cliVersion: string | null;
}

/**
 * GET /usage/subscriptions (REQ-36, Owner and Admin). One card per provider used by at least one non-archived agent's
 * current configuration in the caller's organization (Q5), in MODEL_PROVIDERS order; the windows are the worker host's
 * (host-scoped rows, ADR 0018). Two queries (REQ-53). Only the stored fields are returned: no account data (REQ-56).
 */
export async function getSubscriptions(prisma: PrismaClient, ctx: OrgContext): Promise<UsageSubscriptionsResponse> {
  // CR-8: `now` is always the database clock (one row even when no agent is registered), never the API's.
  const [[head], windows] = await Promise.all([
    prisma.$queryRaw<{ providers: ModelProvider[]; now: Date }[]>`
      SELECT now() AS now, ARRAY(
        SELECT DISTINCT v.provider::text
        FROM "Agent" a JOIN "AgentConfigVersion" v ON v.id = a."currentConfigVersionId"
        WHERE a."organizationId" = ${ctx.organizationId}::uuid AND a."archivedAt" IS NULL) AS providers`,
    prisma.providerUsageWindow.findMany(),
  ]);
  if (!head) throw new Error('No database clock');
  const now = head.now;
  const providers = MODEL_PROVIDERS.filter((p) => head.providers.includes(p));
  const cards = providers.map((provider): SubscriptionCard => {
    const rows = (windows as WindowRow[]).filter((w) => w.provider === provider);
    if (rows.length === 0) return { provider, windows: null, status: null, observedAt: null, exhaustedUntil: null, cliVersion: null };
    const view = (window: UsageWindow) => {
      const row = rows.find((r) => r.window === window);
      if (!row) return null;
      return {
        window,
        utilization: Number(row.utilization),
        resetsAt: row.resetsAt.toISOString(),
        limited: row.limited,
        limitType: row.limitType,
        status: row.status,
        source: row.source,
        observedAt: row.observedAt.toISOString(),
      };
    };
    const newest = rows.reduce((a, b) => (b.observedAt.getTime() > a.observedAt.getTime() ? b : a));
    const exhaustion = providerExhaustion(
      rows.map((r) => ({ window: r.window, utilization: Number(r.utilization), resetsAt: r.resetsAt, limited: r.limited })),
      now,
    );
    return {
      provider,
      windows: { five_hour: view('five_hour'), seven_day: view('seven_day') },
      status: newest.status,
      observedAt: newest.observedAt.toISOString(),
      exhaustedUntil: exhaustion?.resetsAt.toISOString() ?? null,
      cliVersion: newest.cliVersion,
    };
  });
  return { providers: cards, now: now.toISOString() };
}
