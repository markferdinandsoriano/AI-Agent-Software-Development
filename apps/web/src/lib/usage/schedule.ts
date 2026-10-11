import type { UsageRange } from '@aico/shared';
import type { RefreshTiming } from '../live/controller';

/** The earliest of `times` still ahead of `now`, or null (the one reset refresh a page schedules, Phase 7 ux §2.3). */
export function earliestFuture(times: readonly (string | null | undefined)[], now: Date): string | null {
  let earliest: string | null = null;
  for (const time of times) {
    if (!time || Date.parse(time) <= now.getTime()) continue;
    if (earliest === null || Date.parse(time) < Date.parse(earliest)) earliest = time;
  }
  return earliest;
}

/** `/usage` refreshes 10 s after its earliest reset; task pages 70 s after, past the 65 s maximum jitter (ux §2.3). */
export const USAGE_RESET_OFFSET_MS = 10_000;
export const TASK_RESET_OFFSET_MS = 70_000;

/**
 * How `/usage` follows the live stream (Phase 7 perf). Today stays responsive: the default 300 ms / 2 s refresh, and
 * polling while the stream is down. Any longer range reruns a costly aggregation on each refresh for figures one run
 * barely moves, so it refreshes 10 s after events settle, at most every 30 s, and never polls. Undefined is the default.
 */
export const SLOW_USAGE_LIVE = { poll: false, timing: { debounceMs: 10_000, maxWaitMs: 30_000 } } as const satisfies { poll: boolean; timing: RefreshTiming };

export function usageLiveOptions(range: UsageRange): typeof SLOW_USAGE_LIVE | undefined {
  return range === 'today' ? undefined : SLOW_USAGE_LIVE;
}
