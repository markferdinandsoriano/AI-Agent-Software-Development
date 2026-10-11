import { MODEL_PROVIDER_LABELS, type ModelProvider, type SubscriptionCard, type UsageWindow, type UsageWindowView } from '@aico/shared';

/**
 * Phase 7 Usage vocabulary (ux §0, §1): provider and window names, percentages, reset times, card and window states,
 * and the API-equivalent cost wording. Pure functions: `now` is always passed in, so server renders are deterministic.
 */

const isProvider = (value: string): value is ModelProvider => Object.hasOwn(MODEL_PROVIDER_LABELS, value);

/** "Claude" / "OpenAI Codex" for headings, pickers and card titles; null for an unknown value (render it raw, monospace). */
export function providerTitle(provider: string): string | null {
  return isProvider(provider) ? MODEL_PROVIDER_LABELS[provider] : null;
}

const SENTENCE_WORDS: Record<ModelProvider, string> = { anthropic: 'Claude', openai: 'Codex' };

/** "Claude" / "Codex" inside sentences; an unknown value is returned as it is. */
export function providerWord(provider: string): string {
  return isProvider(provider) ? SENTENCE_WORDS[provider] : provider;
}

const WINDOW_WORDS: Record<UsageWindow, { label: string; sentence: string; short: string }> = {
  five_hour: { label: '5-hour window', sentence: '5-hour window', short: '5-hour' },
  seven_day: { label: 'Weekly window', sentence: 'weekly window', short: 'weekly' },
};

/** "5-hour window" / "Weekly window" (a row label). */
export const windowLabel = (window: UsageWindow) => WINDOW_WORDS[window].label;
/** "5-hour window" / "weekly window" (inside a sentence). */
export const windowSentence = (window: UsageWindow) => WINDOW_WORDS[window].sentence;
/** "5-hour" / "weekly" (short positions). */
export const windowShort = (window: UsageWindow) => WINDOW_WORDS[window].short;

/**
 * Whole percent, rounded down (ux §0.4): 0.996 reads 99, only a real 1.0 reads 100, and 1.04 reads 104. Rounded to
 * six decimals first so binary floats (0.29 × 100 = 28.999…) don't lose a point.
 */
export function percentOf(utilization: number): number {
  return Math.floor(Math.round(utilization * 1_000_000) / 10_000);
}

/** "42%", "Under 1%" for a used window below 1% (never "0%" for usage), "0%" only for exactly zero. */
export function formatPercent(utilization: number): string {
  const percent = percentOf(utilization);
  return percent === 0 && utilization > 0 ? 'Under 1%' : `${percent}%`;
}

const pad = (n: number) => String(n).padStart(2, '0');
const WEEKDAY = new Intl.DateTimeFormat('en-US', { weekday: 'short', timeZone: 'UTC' });
const sameUtcDay = (a: Date, b: Date) => a.getUTCFullYear() === b.getUTCFullYear() && a.getUTCMonth() === b.getUTCMonth() && a.getUTCDate() === b.getUTCDate();

/** "14:00 UTC" on the current UTC day, "Mon 14:00 UTC" on any other (ux §0.3, edge 19). */
export function formatResetUtc(iso: string, now: Date): string {
  const at = new Date(iso);
  const time = `${pad(at.getUTCHours())}:${pad(at.getUTCMinutes())}`;
  return sameUtcDay(at, now) ? `${time} UTC` : `${WEEKDAY.format(at)} ${time} UTC`;
}

/** "16:00" when the reset falls on the reader's current local day, else "Mon 16:00" (the local part of a reset). */
export function formatResetLocal(iso: string, now: Date, timeZone: string): string {
  const parts = (date: Date) =>
    Object.fromEntries(
      new Intl.DateTimeFormat('en-US', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
        .formatToParts(date)
        .map((part) => [part.type, part.value]),
    );
  const at = parts(new Date(iso));
  const today = parts(now);
  const time = `${at.hour}:${at.minute}`;
  return at.year === today.year && at.month === today.month && at.day === today.day ? time : `${at.weekday} ${time}`;
}

// Card and window states ---------------------------------------------------------------------------------------

/** At or above this share a window (or a card) is "Near the limit" (ux §1.1, V-1); Codex reports no warning status. */
export const NEAR_RATIO = 0.8;

export type WindowState = 'stale' | 'at_limit' | 'stopped' | 'near' | 'normal';

/** One window's state at `now` (ux §1.2). Stale: the window reset after the observation, so its figure is gone. */
export function windowState(window: Pick<UsageWindowView, 'utilization' | 'resetsAt' | 'limited'>, now: Date): WindowState {
  if (Date.parse(window.resetsAt) <= now.getTime()) return 'stale';
  if (window.utilization >= 1) return 'at_limit';
  if (window.limited) return 'stopped';
  return window.utilization >= NEAR_RATIO ? 'near' : 'normal';
}

export type CardState = 'no_data' | 'normal' | 'near' | 'limit_reached';

/** The card's state (ux §1.1): exhaustion from the API's `exhaustedUntil` (R1), near from the status or a fresh window. */
export function cardState(card: Pick<SubscriptionCard, 'windows' | 'status' | 'exhaustedUntil'>, now: Date): CardState {
  if (card.windows === null) return 'no_data';
  if (card.exhaustedUntil !== null && Date.parse(card.exhaustedUntil) > now.getTime()) return 'limit_reached';
  const windows = [card.windows.five_hour, card.windows.seven_day].filter((window) => window !== null);
  const near = card.status === 'allowed_warning' || windows.some((window) => windowState(window, now) !== 'stale' && window.utilization >= NEAR_RATIO);
  return near ? 'near' : 'normal';
}

/** The window line (ux §1.2). The reset is UTC; the local part is appended by the caller after hydration. */
export function windowText(window: Pick<UsageWindowView, 'utilization' | 'resetsAt' | 'limited'>, provider: string, now: Date): string {
  const reset = formatResetUtc(window.resetsAt, now);
  const used = `${formatPercent(window.utilization)} used`;
  switch (windowState(window, now)) {
    case 'stale':
      return `Reset at ${reset}, after the last observation. The next ${providerWord(provider)} run reports the new figure.`;
    case 'at_limit':
      return `${used} · limit reached · resets ${reset}`;
    case 'stopped':
      return `${used} · ${providerWord(provider)} stopped runs · resets ${reset}`;
    default:
      return `${used} · resets ${reset}`;
  }
}

/** The line under a window naming a model-scoped or other limit (ux §1.2); null when none was reported. */
export function limitTypeLine(limitType: string | null, provider: string): { text: string; code?: string } | null {
  if (!limitType) return null;
  if (limitType === 'seven_day_opus') return { text: 'Claude reported its weekly Opus limit as reached.' };
  if (limitType === 'seven_day_sonnet') return { text: 'Claude reported its weekly Sonnet limit as reached.' };
  // The window names themselves aren't model-scoped: the window text already says the limit was reached.
  if (limitType === 'five_hour' || limitType === 'seven_day') return null;
  if (provider === 'openai') return { text: `Codex reported the limit for ${limitType} as reached.` };
  return { text: `${providerWord(provider)} reported a limit as reached:`, code: limitType };
}

const STATUS_WORDS: Record<string, string> = { allowed: 'Allowed', allowed_warning: 'Allowed, close to the limit', rejected: 'Rejecting runs' };

/** ux §1.3: the provider's raw status in words; an unknown value is rendered raw (monospace) by the caller. */
export function providerStatusText(status: string): { text: string; raw: boolean } {
  return Object.hasOwn(STATUS_WORDS, status) ? { text: STATUS_WORDS[status] as string, raw: false } : { text: status, raw: true };
}

// API-equivalent cost ------------------------------------------------------------------------------------------

/** "$0.012000", "Not reported" (null), or "$0.012000 partial" (some calls reported none) (ux §0.6, §3.6). */
export function apiEquivalentText(cost: string | null, partial: boolean): string {
  // The API's 6-decimal string verbatim (as formatUsd; not imported, to keep this module free of cycles).
  if (cost === null) return 'Not reported';
  return partial ? `$${cost} partial` : `$${cost}`;
}

/** Total tokens of a breakdown row: input + output + cache read + cache write (ux §3.7). */
export const cacheTokens = (row: { cacheReadTokens: number; cacheWriteTokens: number }) => row.cacheReadTokens + row.cacheWriteTokens;

// Overview -----------------------------------------------------------------------------------------------------

function compactWindow(window: UsageWindow, view: UsageWindowView | null, now: Date): string {
  const name = windowShort(window);
  if (view === null) return `${name} not reported`;
  if (windowState(view, now) === 'stale') return `${name} reset since last run`;
  return `${name} ${formatPercent(view.utilization).replace('Under', 'under')}`;
}

/**
 * The overview's one line per provider (Phase 7 ux §6): "Claude: 5-hour 42% · weekly 18%", " (close to the limit)" when
 * near, "Claude: limit reached, runs wait until 14:00 UTC", or "Codex: no data yet". No bars.
 */
export function subscriptionLine(card: SubscriptionCard, now: Date): string {
  const name = providerWord(card.provider);
  const state = cardState(card, now);
  if (card.windows === null) return `${name}: no data yet`;
  if (state === 'limit_reached' && card.exhaustedUntil) return `${name}: limit reached, runs wait until ${formatResetUtc(card.exhaustedUntil, now)}`;
  const line = `${name}: ${compactWindow('five_hour', card.windows.five_hour, now)} · ${compactWindow('seven_day', card.windows.seven_day, now)}`;
  return state === 'near' ? `${line} (close to the limit)` : line;
}

// Waiting tasks ------------------------------------------------------------------------------------------------

/** "Waiting for the Claude 5-hour window to reset at 14:00 UTC" (the Task Board line, AC-40; ux §7.1). */
export function waitingSentence(waitingFor: { provider: string; window: UsageWindow; resetsAt: string }, now: Date): string {
  return `Waiting for the ${providerWord(waitingFor.provider)} ${windowSentence(waitingFor.window)} to reset at ${formatResetUtc(waitingFor.resetsAt, now)}`;
}

/** A snapshot's key for a task's wait ("anthropic|five_hour"), so a page announces only a wait it hasn't announced. */
export const waitingKey = (waitingFor: { provider: string; window: string } | null | undefined): string | null =>
  waitingFor ? `${waitingFor.provider}|${waitingFor.window}` : null;

/** "“{task}” is waiting for the Claude 5-hour window to reset." (ux §2.4), from a `waitingKey`. */
export function waitingAnnouncement(title: string, key: string): string {
  const [provider = '', window = ''] = key.split('|');
  const words = window === 'five_hour' || window === 'seven_day' ? windowSentence(window) : 'usage window';
  return `“${title}” is waiting for the ${providerWord(provider)} ${words} to reset.`;
}
