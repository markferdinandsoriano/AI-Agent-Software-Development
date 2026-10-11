import { z } from 'zod';
import type { UsageWindow } from '@aico/shared';
import type { RateLimitInfo, Usage, WindowObservation } from '../types.ts';
import { windowValuesUsable } from './claude-stream.ts';

/**
 * `codex exec --json` (codex-cli 0.154.0) JSONL, only the fields we use (§8.3). SYNTHETIC: built from the documented
 * shapes in the Phase 7 analysis (§2.4, §8.5) without a real model call; the master records a real fixture later
 * (REQ-58), and anything that does not match degrades to "no observation", never to a failed run.
 *
 * - `token_count` (top level, or nested under `msg` / `payload`): `info.total_token_usage` and `rate_limits.primary` /
 *   `secondary` = `{ used_percent 0–100, window_minutes, resets_at (epoch seconds) }`. Windows are mapped by
 *   `window_minutes` (300 → five_hour, 10080 → seven_day), never by position; other durations are ignored (REQ-33).
 * - `turn.completed`: `usage = { input_tokens, cached_input_tokens, output_tokens }`.
 * - `turn.failed` (`error.message`) and `error` (`message`): failures, and the usage-limit signal.
 * - `item.started` / `item.updated` / `item.completed` with `item.type`: only the item types in CODEX_ALLOWED_ITEM_TYPES
 *   are accepted; any other item (a command, an MCP tool call, a file change, a web search, a plan update, or a type
 *   this parser does not know) is tool use, which a planning call must never do (S1): the call is stopped and refused.
 */
const tokenUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  cached_input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative(),
});
const rateWindowSchema = z.object({
  used_percent: z.number(),
  window_minutes: z.number().int().nullable().optional(),
  resets_at: z.number().nullable().optional(),
  resets_in_seconds: z.number().nullable().optional(),
});
const tokenCountSchema = z.object({
  info: z.object({ total_token_usage: tokenUsageSchema.optional(), last_token_usage: tokenUsageSchema.optional() }).nullable().optional(),
  rate_limits: z.object({ primary: rateWindowSchema.nullable().optional(), secondary: rateWindowSchema.nullable().optional() }).nullable().optional(),
});

const WINDOW_BY_MINUTES: Record<number, UsageWindow> = { 300: 'five_hour', 10080: 'seven_day' };

/** The error codes and texts Codex uses for an exhausted usage window (§2.4 vocabulary, §8.5 rule 3). */
export const CODEX_USAGE_LIMIT_CODES = [
  'usage_limit_reached',
  'rate_limit_reached',
  'UsageLimitExceeded',
  'RateLimitExceeded',
  'usageLimitExceeded',
  'rateLimitExceeded',
  'workspace_owner_usage_limit_reached',
  'workspace_member_usage_limit_reached',
  'workspace_member_credits_depleted',
] as const;
const USAGE_LIMIT_TEXT = /you['’]ve hit your usage limit(?: for ([^.\s]{1,40}))?/i;

/**
 * The only thread items a planning call may produce (S1, allowlist): the model's message and its reasoning, and the
 * CLI's own non-fatal `error` notice. Everything else (`command_execution`, `mcp_tool_call`, `file_change`,
 * `web_search`, `todo_list`, or any unknown type) is treated as tool use.
 */
export const CODEX_ALLOWED_ITEM_TYPES: ReadonlySet<string> = new Set(['agent_message', 'reasoning', 'error']);
const ITEM_EVENT_TYPES = new Set(['item.started', 'item.updated', 'item.completed']);

export interface CodexCallState {
  usage: Usage | null;
  /** The last token_count's rate_limits, as observations (REQ-33: only the last report of a call is stored). */
  windows: WindowObservation[];
  /** The raw last window report, for the reset of a usage-limit error. */
  lastPercent: { window: UsageWindow; usedPercent: number; resetsAt: Date }[];
  errorMessage: string | null;
  rateLimit: RateLimitInfo | null;
  invalidReport: string | null;
  sawTokenCount: boolean;
  /** Set when the stream showed tool use (S1): the call is stopped and fails as a non-retryable policy violation. */
  policyViolation: string | null;
}

export function newCodexCallState(): CodexCallState {
  return { usage: null, windows: [], lastPercent: [], errorMessage: null, rateLimit: null, invalidReport: null, sawTokenCount: false, policyViolation: null };
}

function asObject(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value) ? (value as Record<string, unknown>) : null;
}

function epoch(value: number): Date {
  // Seconds (expected); a millisecond value is recognized by its size.
  return new Date(value > 1e11 ? value : value * 1000);
}

function mapUsage(usage: z.infer<typeof tokenUsageSchema>): Usage {
  const cached = Math.min(usage.cached_input_tokens ?? 0, usage.input_tokens);
  return { inputTokens: usage.input_tokens - cached, outputTokens: usage.output_tokens, cacheReadTokens: cached, cacheWriteTokens: 0 };
}

function tokenCountOf(event: Record<string, unknown>): Record<string, unknown> | null {
  if (event.type === 'token_count') return event;
  for (const key of ['msg', 'payload']) {
    const nested = asObject(event[key]);
    if (nested && nested.type === 'token_count') return nested;
  }
  return null;
}

/** Finds a reset (`resets_at`, `reset_after_seconds`, `resets_in_seconds`) anywhere in a small error object. */
function resetFromError(value: unknown, now: Date, depth = 0): Date | null {
  const object = asObject(value);
  if (!object || depth > 4) return null;
  for (const [key, entry] of Object.entries(object)) {
    if (typeof entry === 'number' && Number.isFinite(entry)) {
      if (key === 'resets_at' || key === 'resetsAt') return epoch(entry);
      if (key === 'reset_after_seconds' || key === 'resets_in_seconds') return new Date(now.getTime() + entry * 1000);
    }
    const nested = resetFromError(entry, now, depth + 1);
    if (nested) return nested;
  }
  return null;
}

/**
 * Applies one JSONL line to the call state. Returns the observations to store now (the window report of a
 * token_count; REQ-35 writes them as soon as they are parsed).
 */
export function applyCodexEvent(line: string, state: CodexCallState, now: Date, cliVersion: string | null): WindowObservation[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return [];
  }
  const event = asObject(parsed);
  if (!event) return [];
  if (typeof event.type === 'string' && ITEM_EVENT_TYPES.has(event.type)) {
    const item = asObject(event.item);
    const itemType = typeof item?.type === 'string' ? item.type : null;
    if (itemType === null || !CODEX_ALLOWED_ITEM_TYPES.has(itemType)) {
      state.policyViolation ??= `Codex attempted tool use (${itemType === null ? 'an item without a type' : `item type ${itemType.slice(0, 60)}`}) in a call that allows none.`;
    }
    return [];
  }
  if (event.type === 'turn.completed') {
    const usage = tokenUsageSchema.safeParse(event.usage);
    if (usage.success) state.usage = mapUsage(usage.data);
    return [];
  }
  if (event.type === 'error' || event.type === 'turn.failed') {
    const error = asObject(event.error);
    const message = typeof event.message === 'string' ? event.message : typeof error?.message === 'string' ? error.message : 'The Codex call failed.';
    state.errorMessage = message.slice(0, 500);
    const text = line.slice(0, 4096);
    const textMatch = USAGE_LIMIT_TEXT.exec(message);
    if (textMatch || CODEX_USAGE_LIMIT_CODES.some((code) => text.includes(code))) {
      const exhausted = [...state.lastPercent].filter((w) => w.usedPercent >= 100).sort((a, b) => b.resetsAt.getTime() - a.resetsAt.getTime())[0];
      const reported = resetFromError(event, now);
      const resetsAt = reported && windowValuesUsable(0, reported, now) ? reported : (exhausted?.resetsAt ?? null);
      state.rateLimit = { provider: 'openai', window: exhausted?.window ?? null, resetsAt, limitType: textMatch?.[1] ? textMatch[1].slice(0, 40) : null };
    }
    return [];
  }
  const tokenCount = tokenCountOf(event);
  if (!tokenCount) return [];
  state.sawTokenCount = true;
  const report = tokenCountSchema.safeParse(tokenCount);
  if (!report.success) {
    state.invalidReport ??= 'unexpected token_count shape';
    return [];
  }
  const total = report.data.info?.total_token_usage;
  if (total && !state.usage) state.usage = mapUsage(total);
  const limits = report.data.rate_limits;
  if (!limits) return [];
  const observations: WindowObservation[] = [];
  const percents: CodexCallState['lastPercent'] = [];
  for (const entry of [limits.primary, limits.secondary]) {
    if (!entry || typeof entry.window_minutes !== 'number') continue;
    const window = WINDOW_BY_MINUTES[entry.window_minutes];
    if (!window) continue; // An unknown duration is ignored, never mis-mapped (edge 10).
    const resetsAt =
      typeof entry.resets_at === 'number' ? epoch(entry.resets_at) : typeof entry.resets_in_seconds === 'number' ? new Date(now.getTime() + entry.resets_in_seconds * 1000) : null;
    const utilization = entry.used_percent / 100;
    if (!resetsAt || !windowValuesUsable(utilization, resetsAt, now)) {
      state.invalidReport ??= `out-of-range ${window} values`;
      return [];
    }
    percents.push({ window, usedPercent: entry.used_percent, resetsAt });
    observations.push({ provider: 'openai', window, utilization, resetsAt, status: null, limited: false, limitType: null, source: 'event', observedAt: now, cliVersion });
  }
  state.windows = observations;
  state.lastPercent = percents;
  return observations;
}
