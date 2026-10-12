import type { ModelProvider } from './agents.ts';
import type { ModelTransportName } from './orchestration.ts';

/**
 * Phase 7 (ADR 0018): subscription usage windows, observed from each CLI call and stored per (provider, window) for the
 * worker host. `five_hour` is Claude's `five_hour` / Codex's 300-minute window; `seven_day` is Claude's `seven_day` /
 * Codex's 10,080-minute window. Other windows are never stored.
 */
export const USAGE_WINDOWS = ['five_hour', 'seven_day'] as const;
export type UsageWindow = (typeof USAGE_WINDOWS)[number];

/**
 * `event`: parsed from the CLI's window report during a call (Claude's `rate_limit_event`); `error`: set from the
 * provider's rate-limit signal on a failed call; `account`: read from the CLI's account query after a call or at worker
 * start (Codex: `codex app-server` `account/rateLimits/read`, REAL-1).
 */
export const USAGE_WINDOW_SOURCES = ['event', 'error', 'account'] as const;
export type UsageWindowSource = (typeof USAGE_WINDOW_SOURCES)[number];

/** The transport a provider's calls go through (REQ-16); the `fake` transport stands in for both in tests. */
export const PROVIDER_TRANSPORTS: Record<ModelProvider, Exclude<ModelTransportName, 'fake' | 'anthropic-api'>> = {
  anthropic: 'claude-cli',
  openai: 'codex-cli',
};

/**
 * Environment variables removed with the dollar limits (Phase 7, ADR 0018): still accepted and ignored, with one startup
 * warning each, by the API and the worker alike (REQ-3, A-8).
 */
export const REMOVED_DOLLAR_LIMIT_VARIABLES = ['WORKER_DEFAULT_DAILY_LIMIT_USD', 'WORKER_DEFAULT_RUN_BUDGET_USD'] as const;

/** The warning for one removed dollar-limit variable. */
export function removedDollarVariableWarning(name: (typeof REMOVED_DOLLAR_LIMIT_VARIABLES)[number]): string {
  return `${name} is no longer used: dollar limits were removed (ADR 0018). Remove it from the environment.`;
}

/** The CLI versions the window parsers and the Codex argv were verified against (REQ-29, REQ-58). */
export const VERIFIED_CLI_VERSIONS = { claude: '2.1.296', codex: '0.154.0' } as const;

/** The fields the exhaustion rule reads from a stored window. */
export interface UsageWindowState {
  provider: ModelProvider;
  window: UsageWindow;
  /** 0–1 (may exceed 1 under overage). */
  utilization: number;
  resetsAt: Date;
  /** The provider refused calls against this window (Claude `status: rejected`, or a rate-limit error). */
  limited: boolean;
}

/**
 * R1 (ADR 0018 amendment, REQ-41): a window is exhausted at `now` while its reset is in the future and either its
 * utilization is at or above 100% or the provider refused calls. `allowed_warning` alone is not exhaustion, and paid
 * extra usage (overage, credits) does not prevent it (Q1).
 */
export function isWindowExhausted(window: Pick<UsageWindowState, 'utilization' | 'resetsAt' | 'limited'>, now: Date): boolean {
  return window.resetsAt.getTime() > now.getTime() && (window.utilization >= 1 || window.limited);
}

/**
 * The provider's exhaustion at `now`: the exhausted window that resets last (work waits until every exhausted window
 * has reset), or null when no window is exhausted. Model-scoped limits defer the whole provider (A-30).
 */
export function providerExhaustion(
  windows: readonly Pick<UsageWindowState, 'window' | 'utilization' | 'resetsAt' | 'limited'>[],
  now: Date,
): { window: UsageWindow; resetsAt: Date } | null {
  let latest: { window: UsageWindow; resetsAt: Date } | null = null;
  for (const window of windows) {
    if (!isWindowExhausted(window, now)) continue;
    if (latest === null || window.resetsAt.getTime() > latest.resetsAt.getTime()) latest = { window: window.window, resetsAt: window.resetsAt };
  }
  return latest;
}

/**
 * Deferral timing (REQ-45, REQ-49, REQ-50): a deferred job runs again at the reset plus a uniform 5–65 s jitter; a
 * rate-limit signal without a usable reset waits 15 minutes; every delay is clamped to [60 s, 7 days + 1 hour]; after 10
 * consecutive signal-path deferrals with no successful model call the next signal fails the run as a retryable model
 * error. A window snapshot is rejected when its reset is more than 8 days ahead or more than 1 day past (REQ-34).
 */
export const USAGE_DEFERRAL = {
  jitterMinMs: 5_000,
  jitterMaxMs: 65_000,
  noResetDelayMs: 15 * 60_000,
  minDelayMs: 60_000,
  maxDelayMs: 7 * 24 * 3_600_000 + 3_600_000,
  maxConsecutiveDeferrals: 10,
  maxResetAheadMs: 8 * 24 * 3_600_000,
  maxResetPastMs: 24 * 3_600_000,
} as const;

/**
 * When a deferred job runs again: the reset (or now + 15 min without one) plus the jitter, clamped to
 * [now + 60 s, now + 7 d + 1 h]. `random` is in [0, 1).
 */
export function deferralRunAfter(resetsAt: Date | null, now: Date, random: number = Math.random()): Date {
  const base = resetsAt ? resetsAt.getTime() : now.getTime() + USAGE_DEFERRAL.noResetDelayMs;
  const jitter = USAGE_DEFERRAL.jitterMinMs + Math.floor(Math.min(Math.max(random, 0), 0.999999) * (USAGE_DEFERRAL.jitterMaxMs - USAGE_DEFERRAL.jitterMinMs));
  const delay = Math.min(Math.max(base + jitter - now.getTime(), USAGE_DEFERRAL.minDelayMs), USAGE_DEFERRAL.maxDelayMs);
  return new Date(now.getTime() + delay);
}
