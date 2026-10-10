import { Prisma, type PrismaClient } from '@aico/database';
import { budgetState, effectiveDailyLimit, orgSpentTodayUsd } from '@aico/orchestration/control';
import type { AgentBudget, UsageQuery, UsageResponse, UsageTotals } from '@aico/shared';
import type { OrgContext } from '../../plugins/auth.ts';

interface GroupRow {
  projectId: string;
  agentId: string;
  model: string;
  costUsd: string;
  inputTokens: string;
  outputTokens: string;
  cacheReadTokens: string;
  cacheWriteTokens: string;
  runCount: number;
}

interface Accumulator {
  costUsd: Prisma.Decimal;
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens: number;
  cacheWriteTokens: number;
  runCount: number;
}

const empty = (): Accumulator => ({
  costUsd: new Prisma.Decimal(0),
  inputTokens: 0,
  outputTokens: 0,
  cacheReadTokens: 0,
  cacheWriteTokens: 0,
  runCount: 0,
});

function add(acc: Accumulator, row: GroupRow): void {
  acc.costUsd = acc.costUsd.plus(row.costUsd);
  acc.inputTokens += Number(row.inputTokens);
  acc.outputTokens += Number(row.outputTokens);
  acc.cacheReadTokens += Number(row.cacheReadTokens);
  acc.cacheWriteTokens += Number(row.cacheWriteTokens);
  acc.runCount += row.runCount;
}

function toTotals(acc: Accumulator): UsageTotals {
  return { ...acc, costUsd: acc.costUsd.toFixed(6) };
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

const byCostDesc = (a: { costUsd: string }, b: { costUsd: string }) => new Prisma.Decimal(b.costUsd).comparedTo(a.costUsd);

/**
 * GET /usage (REQ-24). One aggregate over CostRecord grouped by (project, agent, model) — each run has exactly one
 * of each, so distinct-run counts add up — then every breakdown is summed from those rows, so all reconcile exactly
 * to the totals. Department is the agent's current department (A-16). "Today" is the UTC day by the database clock.
 */
export async function getUsage(
  prisma: PrismaClient,
  ctx: OrgContext,
  query: UsageQuery,
  options: { defaultDailyLimitUsd: string },
): Promise<UsageResponse> {
  const [bounds] = await prisma.$queryRaw<{ today: Date; from: Date; now: Date }[]>`
    SELECT (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') AS today,
           (date_trunc('day', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - ${query.range === '30d' ? 29 : 0} * interval '1 day' AS "from",
           now() AS now`;
  if (!bounds) throw new Error('No database clock');
  const rows = await prisma.$queryRaw<GroupRow[]>`
    SELECT "projectId", "agentId", model,
           SUM("costUsd")::text AS "costUsd",
           SUM("inputTokens")::text AS "inputTokens",
           SUM("outputTokens")::text AS "outputTokens",
           SUM("cacheReadTokens")::text AS "cacheReadTokens",
           SUM("cacheWriteTokens")::text AS "cacheWriteTokens",
           COUNT(DISTINCT "runId")::int AS "runCount"
    FROM "CostRecord"
    WHERE "organizationId" = ${ctx.organizationId}::uuid AND "createdAt" >= ${bounds.from}
    GROUP BY "projectId", "agentId", model`;

  const [organization, agents, spentRows, orgSpent] = await Promise.all([
    prisma.organization.findUniqueOrThrow({
      where: { id: ctx.organizationId },
      select: { dailyCostLimitUsd: true, requirePlanApproval: true },
    }),
    prisma.agent.findMany({
      where: { organizationId: ctx.organizationId, OR: [{ archivedAt: null }, { id: { in: rows.map((r) => r.agentId) } }] },
      select: {
        id: true,
        name: true,
        role: true,
        departmentId: true,
        archivedAt: true,
        suspendedAt: true,
        currentConfigVersion: { select: { dailyCostLimitUsd: true } },
      },
    }),
    prisma.costRecord.groupBy({
      by: ['agentId'],
      where: { organizationId: ctx.organizationId, createdAt: { gte: bounds.today } },
      _sum: { costUsd: true },
    }),
    orgSpentTodayUsd(prisma, ctx.organizationId),
  ]);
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

  const byProject = [...groupBy(rows, (r) => r.projectId)].map(([projectId, acc]) => ({
    projectId,
    name: projectName.get(projectId) ?? '',
    ...toTotals(acc),
  }));
  const byAgent = [...groupBy(rows, (r) => r.agentId)].map(([agentId, acc]) => {
    const agent = agentById.get(agentId);
    if (!agent) throw new Error(`Cost record agent ${agentId} is not in the organization`);
    return { agentId, name: agent.name, role: agent.role, ...toTotals(acc) };
  });
  const byDepartment = [...groupBy(rows, (r) => agentById.get(r.agentId)?.departmentId ?? '')].map(([departmentId, acc]) => ({
    departmentId,
    name: departmentName.get(departmentId) ?? '',
    ...toTotals(acc),
  }));
  const byModel = [...groupBy(rows, (r) => r.model)].map(([model, acc]) => ({ model, ...toTotals(acc) }));

  const spentByAgent = new Map(spentRows.map((row) => [row.agentId, row._sum.costUsd ?? new Prisma.Decimal(0)]));
  const share = (spent: Prisma.Decimal, limit: Prisma.Decimal | null) =>
    limit === null ? new Prisma.Decimal(0) : limit.isZero() ? new Prisma.Decimal(Infinity) : spent.dividedBy(limit);
  const agentBudgets = agents
    .filter((agent) => agent.archivedAt === null)
    .map((agent) => {
      const own = agent.currentConfigVersion?.dailyCostLimitUsd ?? null;
      const limit = effectiveDailyLimit(own, options.defaultDailyLimitUsd);
      const spent = spentByAgent.get(agent.id) ?? new Prisma.Decimal(0);
      const budget: AgentBudget = {
        agentId: agent.id,
        name: agent.name,
        role: agent.role,
        limitUsd: limit?.toFixed(2) ?? null,
        limitSource: own === null ? 'worker_default' : 'agent',
        spentTodayUsd: spent.toFixed(6),
        state: agent.suspendedAt !== null ? 'suspended' : budgetState(spent, limit),
      };
      return { budget, share: share(spent, limit) };
    })
    .sort((a, b) => b.share.comparedTo(a.share) || a.budget.name.localeCompare(b.budget.name))
    .map((entry) => entry.budget);

  return {
    range: query.range,
    from: bounds.from.toISOString(),
    to: bounds.now.toISOString(),
    totals: toTotals(total),
    byProject: byProject.sort(byCostDesc),
    byAgent: byAgent.sort(byCostDesc),
    byDepartment: byDepartment.sort(byCostDesc),
    byModel: byModel.sort(byCostDesc),
    limits: {
      organizationDailyLimitUsd: organization.dailyCostLimitUsd?.toFixed(2) ?? null,
      organizationSpentTodayUsd: orgSpent.toFixed(6),
      organizationState: budgetState(orgSpent, organization.dailyCostLimitUsd),
      requirePlanApproval: organization.requirePlanApproval,
      agents: agentBudgets,
    },
  };
}
