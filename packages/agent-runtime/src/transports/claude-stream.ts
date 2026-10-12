import { z } from 'zod';
import { USAGE_DEFERRAL, type UsageWindow } from '@aico/shared';
import type { RateLimitInfo, WindowObservation } from '../types.ts';

/**
 * `rate_limit_event.rate_limit_info` of `claude` 2.1.296 (stream-json), only the fields we use; unknown fields (overage,
 * account data) are dropped by the schema and never stored (REQ-32, REQ-56). `utilization` is 0–1, `resetsAt` epoch
 * seconds.
 */
const windowSchema = z.object({ utilization: z.number(), resetsAt: z.number().int() });
const rateLimitInfoSchema = z.object({
  status: z.string().min(1).max(40),
  resetsAt: z.number().int().optional(),
  rateLimitType: z.string().min(1).max(40).optional(),
  unifiedWindows: z.object({ five_hour: windowSchema.optional(), seven_day: windowSchema.optional() }).optional(),
});
const rateLimitEventSchema = z.object({ type: z.literal('rate_limit_event'), rate_limit_info: rateLimitInfoSchema });

export type ClaudeRateLimitInfo = z.infer<typeof rateLimitInfoSchema>;

/** The stored window a Claude limit name belongs to: `five_hour*` and `seven_day*` (incl. `seven_day_opus`), else none. */
export function claudeWindowFor(rateLimitType: string | undefined): UsageWindow | null {
  if (!rateLimitType) return null;
  if (rateLimitType.startsWith('five_hour')) return 'five_hour';
  if (rateLimitType.startsWith('seven_day')) return 'seven_day';
  return null;
}

/** REQ-34: a report is usable only with utilization ≥ 0 and a reset at most 8 days ahead and at most 1 day past. */
export function windowValuesUsable(utilization: number, resetsAt: Date, now: Date): boolean {
  if (!Number.isFinite(utilization) || utilization < 0) return false;
  const delta = resetsAt.getTime() - now.getTime();
  return delta <= USAGE_DEFERRAL.maxResetAheadMs && delta >= -USAGE_DEFERRAL.maxResetPastMs;
}

export type ParsedRateLimitEvent =
  | { kind: 'none' }
  | { kind: 'invalid'; reason: string }
  | { kind: 'report'; info: ClaudeRateLimitInfo; observations: WindowObservation[]; rejected: RateLimitInfo | null };

/**
 * Turns one stream-json event into window observations when it is a `rate_limit_event` (REQ-32): both unified windows
 * are stored with the event's `status`; `limited` is set when the status is `rejected`, on the window named by
 * `rateLimitType`, or on both when it names neither (A-16). A model-scoped name (`seven_day_opus`) is kept as
 * `limitType` on the limited row. Out-of-range values make the whole report unusable (REQ-34).
 */
export function parseClaudeRateLimitEvent(event: unknown, now: Date, cliVersion: string | null): ParsedRateLimitEvent {
  if (typeof event !== 'object' || event === null || (event as { type?: unknown }).type !== 'rate_limit_event') return { kind: 'none' };
  const parsed = rateLimitEventSchema.safeParse(event);
  if (!parsed.success) return { kind: 'invalid', reason: 'unexpected rate_limit_event shape' };
  const info = parsed.data.rate_limit_info;
  const rejected = info.status === 'rejected';
  const named = claudeWindowFor(info.rateLimitType);
  const limitType = info.rateLimitType && info.rateLimitType !== 'five_hour' && info.rateLimitType !== 'seven_day' ? info.rateLimitType : null;
  const observations: WindowObservation[] = [];
  for (const window of ['five_hour', 'seven_day'] as const) {
    const values = info.unifiedWindows?.[window];
    if (!values) continue;
    const resetsAt = new Date(values.resetsAt * 1000);
    if (!windowValuesUsable(values.utilization, resetsAt, now)) return { kind: 'invalid', reason: `out-of-range ${window} values` };
    const limited = rejected && (named === null || named === window);
    observations.push({
      provider: 'anthropic',
      window,
      utilization: values.utilization,
      resetsAt,
      status: info.status,
      limited,
      limitType: limited ? limitType : null,
      source: 'event',
      observedAt: now,
      cliVersion,
    });
  }
  let rejection: RateLimitInfo | null = null;
  if (rejected) {
    const window = named ?? (observations.find((o) => o.utilization >= 1)?.window ?? null);
    const resetFromEvent = info.resetsAt !== undefined ? new Date(info.resetsAt * 1000) : null;
    const resetFromWindow = window ? (observations.find((o) => o.window === window)?.resetsAt ?? null) : null;
    const resetsAt = resetFromEvent ?? resetFromWindow;
    rejection = { provider: 'anthropic', window, resetsAt: resetsAt && windowValuesUsable(0, resetsAt, now) ? resetsAt : null, limitType };
  }
  return { kind: 'report', info, observations, rejected: rejection };
}
