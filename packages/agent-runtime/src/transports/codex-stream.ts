import { z } from 'zod';
import type { RateLimitInfo, Usage } from '../types.ts';
import { windowValuesUsable } from './claude-stream.ts';

/**
 * `codex exec --json` (codex-cli 0.154.0) JSONL, only the fields we use. Recorded 2026-10-11 (fixture
 * `codex-0.154.0-exec-success.jsonl`): `thread.started`, `turn.started`, `item.*` and `turn.completed`; the stream carries
 * **no** window report (no `token_count`, no `rate_limits`). Codex windows are read after each call from
 * `codex app-server` (`account/rateLimits/read`, codex-rate-limits.ts).
 *
 * - `turn.completed`: `usage = { input_tokens, cached_input_tokens, cache_write_input_tokens, output_tokens }`
 *   (`input_tokens` includes the cached and cache-write tokens).
 * - `turn.failed` (`error.message`) and `error` (`message`): failures, and the usage-limit signal.
 * - `item.started` / `item.updated` / `item.completed` with `item.type`: only the item types in CODEX_ALLOWED_ITEM_TYPES
 *   are accepted; any other item (a command, an MCP tool call, a file change, a web search, a plan update, or a type
 *   this parser does not know) is tool use, which a planning call must never do (S1): the call is stopped and refused.
 */
const tokenUsageSchema = z.object({
  input_tokens: z.number().int().nonnegative(),
  cached_input_tokens: z.number().int().nonnegative().optional(),
  cache_write_input_tokens: z.number().int().nonnegative().optional(),
  output_tokens: z.number().int().nonnegative(),
});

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
  errorMessage: string | null;
  rateLimit: RateLimitInfo | null;
  /** Set when the stream showed tool use (S1): the call is stopped and fails as a non-retryable policy violation. */
  policyViolation: string | null;
}

export function newCodexCallState(): CodexCallState {
  return { usage: null, errorMessage: null, rateLimit: null, policyViolation: null };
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
  const written = Math.min(usage.cache_write_input_tokens ?? 0, usage.input_tokens - cached);
  return { inputTokens: usage.input_tokens - cached - written, outputTokens: usage.output_tokens, cacheReadTokens: cached, cacheWriteTokens: written };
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

/** Applies one JSONL line to the call state. */
export function applyCodexEvent(line: string, state: CodexCallState, now: Date): void {
  let parsed: unknown;
  try {
    parsed = JSON.parse(line);
  } catch {
    return;
  }
  const event = asObject(parsed);
  if (!event) return;
  if (typeof event.type === 'string' && ITEM_EVENT_TYPES.has(event.type)) {
    const item = asObject(event.item);
    const itemType = typeof item?.type === 'string' ? item.type : null;
    if (itemType === null || !CODEX_ALLOWED_ITEM_TYPES.has(itemType)) {
      state.policyViolation ??= `Codex attempted tool use (${itemType === null ? 'an item without a type' : `item type ${itemType.slice(0, 60)}`}) in a call that allows none.`;
    }
    return;
  }
  if (event.type === 'turn.completed') {
    const usage = tokenUsageSchema.safeParse(event.usage);
    if (usage.success) state.usage = mapUsage(usage.data);
    return;
  }
  if (event.type === 'error' || event.type === 'turn.failed') {
    const error = asObject(event.error);
    const message = typeof event.message === 'string' ? event.message : typeof error?.message === 'string' ? error.message : 'The Codex call failed.';
    state.errorMessage = message.slice(0, 500);
    const text = line.slice(0, 4096);
    const textMatch = USAGE_LIMIT_TEXT.exec(message);
    if (textMatch || CODEX_USAGE_LIMIT_CODES.some((code) => text.includes(code))) {
      // The window and, when the error names none, the reset come from the account read after the call.
      const reported = resetFromError(event, now);
      const resetsAt = reported && windowValuesUsable(0, reported, now) ? reported : null;
      state.rateLimit = { provider: 'openai', window: null, resetsAt, limitType: textMatch?.[1] ? textMatch[1].slice(0, 40) : null };
    }
    return;
  }
  return;
}
