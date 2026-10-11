import type { RateLimitInfo, RunFailure } from '@aico/agent-runtime';
import type { CheckStep, RunFailureDetail } from '@aico/shared';

/**
 * A failure that ends a coding run, with its detail, status, failed step and block reason (Phase 4, Phase 5). Phase 7:
 * `deferred` with its deferral when a usage window was exhausted (never a failure, REQ-45/REQ-46).
 */
export class Fatal extends Error {
  constructor(
    readonly failure: RunFailure,
    readonly detail: RunFailureDetail | null,
    readonly status: 'failed' | 'cancelled' | 'timed_out' | 'deferred' = 'failed',
    readonly failedStep: CheckStep | null = null,
    readonly block: 'agent_unavailable' | null = null,
    readonly deferral: RateLimitInfo | null = null,
    /** QA-1: the deferral came from a preflight exhaustion check, not a call's rate-limit signal. */
    readonly deferralPreflight = false,
  ) {
    super(failure.message);
  }
}

/** The run was stopped (owner cancel, shutdown or a lost lease): retryable unless completion decides otherwise. */
export const cancelled = () => new Fatal({ category: 'model_error', message: 'The run was stopped.', retryable: true }, null, 'cancelled');
