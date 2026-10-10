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

/** The transport-level cap (`--max-budget-usd`): the remaining daily budget, or the default when there is no limit (A-6). */
export function runBudgetUsd(input: { spentTodayUsd: Decimal; dailyLimitUsd: Decimal | null; defaultRunBudgetUsd: string }): string {
  const budget =
    input.dailyLimitUsd === null ? new Prisma.Decimal(input.defaultRunBudgetUsd) : input.dailyLimitUsd.minus(input.spentTodayUsd);
  return Prisma.Decimal.max(budget, 0).toFixed(6);
}
