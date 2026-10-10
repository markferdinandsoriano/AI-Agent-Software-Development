import { Prisma } from '@aico/database';
import { type AgentSuspendedReason, BUDGET_NEAR_RATIO, type BudgetState } from '@aico/shared';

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

/** The organization's daily cap is reached (at or over), so no further model call may start (REQ-16). */
export function orgLimitReached(orgSpentTodayUsd: Decimal, orgDailyLimitUsd: Decimal | null): boolean {
  return orgDailyLimitUsd !== null && orgSpentTodayUsd.greaterThanOrEqualTo(orgDailyLimitUsd);
}

/** Before a model call: the organization limit blocks the run without suspending the agent (it is not at fault). */
export function checkOrgPreCall(input: { orgSpentTodayUsd: Decimal; orgDailyLimitUsd: Decimal | null }): boolean {
  return orgLimitReached(input.orgSpentTodayUsd, input.orgDailyLimitUsd);
}

/** Spend against a limit: `near` from BUDGET_NEAR_RATIO (A-19), `over` at or above it, `ok` without a limit. */
export function budgetState(spentUsd: Decimal, limitUsd: Decimal | null): Exclude<BudgetState, 'suspended'> {
  if (limitUsd === null) return 'ok';
  if (spentUsd.greaterThanOrEqualTo(limitUsd)) return 'over';
  return spentUsd.greaterThanOrEqualTo(limitUsd.times(BUDGET_NEAR_RATIO)) ? 'near' : 'ok';
}

/**
 * The transport-level cap (`--max-budget-usd`): the remaining daily budget when the agent has a limit; otherwise the
 * default per-run cap (A-6), further bounded by what the worker default daily limit leaves, and in every case by
 * what the organization's daily limit leaves (REQ-18).
 */
export function runBudgetUsd(input: {
  spentTodayUsd: Decimal;
  dailyLimitUsd: Decimal | null;
  defaultRunBudgetUsd: string;
  defaultDailyLimitUsd?: string | null;
  orgRemainingUsd?: Decimal | null;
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
  if (input.orgRemainingUsd != null) budget = Prisma.Decimal.min(budget, input.orgRemainingUsd);
  return Prisma.Decimal.max(budget, 0).toFixed(6);
}
