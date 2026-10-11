import type { RunFailure } from '@aico/agent-runtime';
import type { CheckStep, GitHubPermission, IncompatibleReason, RunFailureDetail, RunFailureReason } from '@aico/shared';

/** A failure that ends a coding run, with its detail, status, failed step and block reason (Phase 4, Phase 5). */
export class Fatal extends Error {
  constructor(
    readonly failure: RunFailure,
    readonly detail: RunFailureDetail | null,
    readonly status: 'failed' | 'cancelled' | 'timed_out' = 'failed',
    readonly failedStep: CheckStep | null = null,
    readonly block: 'agent_unavailable' | 'org_budget_exceeded' | null = null,
    /**
     * ADR 0019: `branch_exists` under provider_refused; the permission under github_permission_missing; the compatibility
     * rule under link_incompatible; the connection's status detail under github_connection_invalid.
     */
    readonly extra: {
      reason?: RunFailureReason | null;
      permission?: GitHubPermission | null;
      incompatibleReason?: IncompatibleReason | null;
      statusDetail?: string | null;
    } = {},
  ) {
    super(failure.message);
  }
}

/** The run was stopped (owner cancel, shutdown or a lost lease): retryable unless completion decides otherwise. */
export const cancelled = () => new Fatal({ category: 'model_error', message: 'The run was stopped.', retryable: true }, null, 'cancelled');
