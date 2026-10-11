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
