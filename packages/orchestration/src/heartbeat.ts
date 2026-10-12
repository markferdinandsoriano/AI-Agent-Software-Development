/** What one lease renewal found: `cancelling` means the lease is held but the owner is cancelling the project. */
export type HeartbeatResult = 'held' | 'lost' | 'error' | 'cancelling';

/** Why a run is being stopped from the heartbeat. */
export type AbortReason = 'lease_lost' | 'owner_cancel';

/**
 * Decides when a run must stop. A renewal that reports the lease gone aborts at once; a renewal that merely failed
 * (database blip) is tolerated once, so a transient error does not waste a paid call. The lease (120 s) outlives
 * two heartbeats (30 s), so one tolerated failure cannot let another worker reclaim it. A project being cancelled
 * stops the run for the owner (Phase 2B).
 */
export class HeartbeatPolicy {
  private consecutiveFailures = 0;

  constructor(private readonly maxConsecutiveFailures = 2) {}

  /** Returns why the run should be aborted, or null to keep running. */
  record(result: HeartbeatResult): AbortReason | null {
    if (result === 'lost') return 'lease_lost';
    if (result === 'cancelling') return 'owner_cancel';
    if (result === 'held') {
      this.consecutiveFailures = 0;
      return null;
    }
    this.consecutiveFailures++;
    return this.consecutiveFailures >= this.maxConsecutiveFailures ? 'lease_lost' : null;
  }
}
