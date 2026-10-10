import { Prisma } from '@aico/database';
import type { AgentSuspendedReason } from '@aico/shared';

/** Budget arithmetic uses Prisma.Decimal throughout; JS numbers never hold money here. */
type Decimal = Prisma.Decimal;

/** Before a model call: today's (UTC) spend at or above the limit blocks the run. */
export function checkPreCall(input: { spentTodayUsd: Decimal; dailyLimitUsd: Decimal | null }): AgentSuspendedReason | null {
  if (input.dailyLimitUsd === null) return null;
  return input.spentTodayUsd.greaterThanOrEqualTo(input.dailyLimitUsd) ? 'daily_cost_limit' : null;
}

/** After the calls: tokens over the per-run limit, or the day's spend (including this run) above the limit. */
export function checkPostCall(input: {
  runTokens: number;
  maxTokensPerRun: number | null;
  spentTodayUsd: Decimal;
  dailyLimitUsd: Decimal | null;
}): AgentSuspendedReason | null {
  if (input.maxTokensPerRun !== null && input.runTokens > input.maxTokensPerRun) return 'max_tokens_per_run';
  if (input.dailyLimitUsd !== null && input.spentTodayUsd.greaterThan(input.dailyLimitUsd)) return 'daily_cost_limit';
  return null;
}

/**
 * The daily limit enforced for an agent: its own, or the worker-wide default (WORKER_DEFAULT_DAILY_LIMIT_USD) when it
 * has none, so no agent can spend without a ceiling.
 */
export function effectiveDailyLimit(agentLimitUsd: Decimal | null, defaultDailyLimitUsd: string | null): Decimal | null {
  if (agentLimitUsd !== null) return agentLimitUsd;
  return defaultDailyLimitUsd === null ? null : new Prisma.Decimal(defaultDailyLimitUsd);
}

/**
 * The transport-level cap (`--max-budget-usd`): the remaining daily budget when the agent has a limit; otherwise the
 * default per-run cap (A-6), further bounded by what the worker default daily limit leaves.
 */
export function runBudgetUsd(input: {
  spentTodayUsd: Decimal;
  dailyLimitUsd: Decimal | null;
  defaultRunBudgetUsd: string;
  defaultDailyLimitUsd?: string | null;
}): string {
  let budget: Decimal;
  if (input.dailyLimitUsd !== null) {
    budget = input.dailyLimitUsd.minus(input.spentTodayUsd);
  } else {
    budget = new Prisma.Decimal(input.defaultRunBudgetUsd);
    if (input.defaultDailyLimitUsd != null) {
      budget = Prisma.Decimal.min(budget, new Prisma.Decimal(input.defaultDailyLimitUsd).minus(input.spentTodayUsd));
    }
  }
  return Prisma.Decimal.max(budget, 0).toFixed(6);
}
