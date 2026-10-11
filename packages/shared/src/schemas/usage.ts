import { z } from 'zod';
import { AGENT_ROLES } from '../agents.ts';
import { isoDateTimeSchema } from './common.ts';
import { usdCostSchema } from './projects.ts';

/** `today`: the current UTC day (database clock). `30d`: from 00:00 UTC 29 days ago through now (30 UTC days). */
export const USAGE_RANGES = ['today', '30d'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

export const usageQuerySchema = z.object({ range: z.enum(USAGE_RANGES).default('today') });
export type UsageQuery = z.infer<typeof usageQuerySchema>;

/**
 * Sums of transport-reported cost records in the range. `runCount` counts runs started in the range, including
 * runs that made no model call (for example blocked by a budget before the call).
 */
export const usageTotalsSchema = z.object({
  costUsd: usdCostSchema,
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  runCount: z.number().int().nonnegative(),
});
export type UsageTotals = z.infer<typeof usageTotalsSchema>;

/** A daily limit as configured: a two-decimal USD string such as "5.00". */
export const usdLimitSchema = z.string().regex(/^\d+\.\d{2}$/);

export const BUDGET_STATES = ['ok', 'near', 'over', 'suspended'] as const;
export type BudgetState = (typeof BUDGET_STATES)[number];

export const agentBudgetSchema = z.object({
  agentId: z.uuid(),
  name: z.string(),
  role: z.enum(AGENT_ROLES),
  /** The effective daily limit; null only when the worker default is disabled and the agent has none. */
  limitUsd: usdLimitSchema.nullable(),
  /** `worker_default`: the agent sets no limit and WORKER_DEFAULT_DAILY_LIMIT_USD applies. */
  limitSource: z.enum(['agent', 'worker_default']),
  spentTodayUsd: usdCostSchema,
  /** `near` from 80% of the limit (A-19); `suspended` when budget enforcement suspended the agent. */
  state: z.enum(BUDGET_STATES),
});
export type AgentBudget = z.infer<typeof agentBudgetSchema>;

/** Every breakdown sums exactly to `totals` (department is the agent's current department, A-16). */
export const usageResponseSchema = z.object({
  range: z.enum(USAGE_RANGES),
  from: isoDateTimeSchema,
  to: isoDateTimeSchema,
  totals: usageTotalsSchema,
  byProject: z.array(usageTotalsSchema.extend({ projectId: z.uuid(), name: z.string() })),
  /** `archived`: the agent was archived since; its spend still counts. */
  byAgent: z.array(usageTotalsSchema.extend({ agentId: z.uuid(), name: z.string(), role: z.enum(AGENT_ROLES), archived: z.boolean() })),
  byDepartment: z.array(usageTotalsSchema.extend({ departmentId: z.uuid(), name: z.string() })),
  byModel: z.array(usageTotalsSchema.extend({ model: z.string() })),
  limits: z.object({
    organizationDailyLimitUsd: usdLimitSchema.nullable(),
    organizationSpentTodayUsd: usdCostSchema,
    /** `ok` also when there is no organization limit. Never `suspended`. */
    organizationState: z.enum(BUDGET_STATES),
    requirePlanApproval: z.boolean(),
    /** Every non-archived agent, highest share of its limit first. */
    agents: z.array(agentBudgetSchema),
  }),
});
export type UsageResponse = z.infer<typeof usageResponseSchema>;
