export type HeartbeatResult = 'held' | 'lost' | 'error';

/**
 * Decides when a run must stop because of its lease. A renewal that reports the lease gone aborts at once; a
 * renewal that merely failed (database blip) is tolerated once, so a transient error does not waste a paid call.
 * The lease (120 s) outlives two heartbeats (30 s), so one tolerated failure cannot let another worker reclaim it.
 */
export class HeartbeatPolicy {
  private consecutiveFailures = 0;

  constructor(private readonly maxConsecutiveFailures = 2) {}

  /** Returns true when the run should be aborted. */
  record(result: HeartbeatResult): boolean {
    if (result === 'lost') return true;
    if (result === 'held') {
      this.consecutiveFailures = 0;
      return false;
    }
    this.consecutiveFailures++;
    return this.consecutiveFailures >= this.maxConsecutiveFailures;
  }
}
