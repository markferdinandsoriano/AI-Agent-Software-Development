import { z } from 'zod';
import { AGENT_ROLES, MODEL_PROVIDERS } from '../agents.ts';
import { MODEL_TRANSPORTS } from '../orchestration.ts';
import { USAGE_WINDOW_SOURCES, USAGE_WINDOWS } from '../usage-windows.ts';
import { isoDateTimeSchema } from './common.ts';
import { usdCostSchema } from './projects.ts';

/** `today`: the current UTC day (database clock). `30d`: from 00:00 UTC 29 days ago through now (30 UTC days). */
export const USAGE_RANGES = ['today', '30d'] as const;
export type UsageRange = (typeof USAGE_RANGES)[number];

export const usageQuerySchema = z.object({ range: z.enum(USAGE_RANGES).default('today') });
export type UsageQuery = z.infer<typeof usageQuerySchema>;

/**
 * Sums of the cost records (one per model call) in the range. `runCount` counts runs started in the range, including
 * runs that made no model call. Tokens: `inputTokens` excludes cache reads and writes; `totalTokens` is input + output
 * + cache read + cache write.
 *
 * `apiEquivalentCostUsd` (Phase 7, REQ-13/REQ-37): what the calls would cost at API prices as the CLI reported it; a
 * subscription doesn't charge it and nothing limits it. It is the sum of the calls that reported a cost, null when no
 * call in the group reported one (Codex reports none; also null with no calls). `costPartial` is true when some calls
 * in the group reported a cost and others didn't.
 */
export const usageTotalsSchema = z.object({
  apiEquivalentCostUsd: usdCostSchema.nullable(),
  costPartial: z.boolean(),
  inputTokens: z.number().int().nonnegative(),
  outputTokens: z.number().int().nonnegative(),
  cacheReadTokens: z.number().int().nonnegative(),
  cacheWriteTokens: z.number().int().nonnegative(),
  totalTokens: z.number().int().nonnegative(),
  runCount: z.number().int().nonnegative(),
});
export type UsageTotals = z.infer<typeof usageTotalsSchema>;

/**
 * GET /usage (every member). Every breakdown sums exactly to `totals` (tokens and runs; department is the agent's
 * current department, A-16). Breakdowns are sorted by `totalTokens` descending, then name (provider, model id). Runs
 * count toward the provider and model of their agent's configuration version at the time of the run.
 */
export const usageResponseSchema = z.object({
  range: z.enum(USAGE_RANGES),
  from: isoDateTimeSchema,
  to: isoDateTimeSchema,
  totals: usageTotalsSchema,
  byProject: z.array(usageTotalsSchema.extend({ projectId: z.uuid(), name: z.string() })),
  /** `archived`: the agent was archived since; its usage still counts. */
  byAgent: z.array(usageTotalsSchema.extend({ agentId: z.uuid(), name: z.string(), role: z.enum(AGENT_ROLES), archived: z.boolean() })),
  byDepartment: z.array(usageTotalsSchema.extend({ departmentId: z.uuid(), name: z.string() })),
  /** Phase 7: one row per provider (sums its models). */
  byProvider: z.array(usageTotalsSchema.extend({ provider: z.enum(MODEL_PROVIDERS) })),
  /** One row per (provider, model). */
  byModel: z.array(usageTotalsSchema.extend({ provider: z.enum(MODEL_PROVIDERS), model: z.string() })),
  /** The transports of the runs started in the range, sorted (`fake` marks test-transport usage: show its badge). */
  transports: z.array(z.enum(MODEL_TRANSPORTS)),
});
export type UsageResponse = z.infer<typeof usageResponseSchema>;

/**
 * One subscription window as the worker host's CLI last reported it (ADR 0018). `utilization` is 0–1 (above 1 under
 * overage; show the real value, cap the bar). `resetsAt` may be in the past: the window has reset since the
 * observation (stale; show no percentage). `limited`: the provider refused calls against it. `limitType`: the
 * provider's limit name when a model-scoped or other limit was reported (`seven_day_opus`, a Codex model…), else null.
 */
export const usageWindowSchema = z.object({
  window: z.enum(USAGE_WINDOWS),
  utilization: z.number().nonnegative(),
  resetsAt: isoDateTimeSchema,
  limited: z.boolean(),
  limitType: z.string().nullable(),
  /** The raw status the provider reported (`allowed`, `allowed_warning`, `rejected`; Codex: null). */
  status: z.string().nullable(),
  source: z.enum(USAGE_WINDOW_SOURCES),
  observedAt: isoDateTimeSchema,
});
export type UsageWindowView = z.infer<typeof usageWindowSchema>;

/**
 * A provider card. `windows` is null when the provider has no observation yet ("No data yet"); a single window is null
 * when that window was never reported ("Not reported yet"). `status`, `observedAt` and `cliVersion` come from the newest
 * observation of either window. `exhaustedUntil` is set while the provider is exhausted (R1): the latest reset among
 * its exhausted windows; new runs on the provider wait until then.
 */
export const subscriptionCardSchema = z.object({
  provider: z.enum(MODEL_PROVIDERS),
  windows: z.object({ five_hour: usageWindowSchema.nullable(), seven_day: usageWindowSchema.nullable() }).nullable(),
  status: z.string().nullable(),
  observedAt: isoDateTimeSchema.nullable(),
  exhaustedUntil: isoDateTimeSchema.nullable(),
  cliVersion: z.string().nullable(),
});
export type SubscriptionCard = z.infer<typeof subscriptionCardSchema>;

/**
 * GET /usage/subscriptions (Owner and Admin; a Viewer gets 403). One card per provider used by at least one
 * non-archived agent's current configuration in the caller's organization, in MODEL_PROVIDERS order (Claude, then
 * Codex). The windows themselves belong to the worker host's CLI logins and are shared by every organization on it.
 * No account identifiers, plan names or credit balances are ever returned.
 */
export const usageSubscriptionsResponseSchema = z.object({
  providers: z.array(subscriptionCardSchema),
  /** The server's clock when the response was built (for stale and exhausted states). */
  now: isoDateTimeSchema,
});
export type UsageSubscriptionsResponse = z.infer<typeof usageSubscriptionsResponseSchema>;
