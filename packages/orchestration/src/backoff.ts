const BASE_MS = 5_000;
const MAX_MS = 5 * 60_000;

/** Retry delay after the given (1-based) failed attempt: min(2^attempt × 5 s, 5 min). */
export function backoffMs(attempt: number): number {
  return Math.min(2 ** attempt * BASE_MS, MAX_MS);
}
