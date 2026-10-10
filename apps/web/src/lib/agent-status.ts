import type { AgentSuspendedReason } from '@aico/shared';

export type AgentBadgeVariant = 'success' | 'neutral' | 'warning';

/** One status badge per agent: Archived, then Suspended (which implies disabled), then Enabled/Disabled. */
export function agentStatusBadge(agent: { enabled: boolean; archived: boolean; suspended: boolean }): {
  label: string;
  variant: AgentBadgeVariant;
} {
  if (agent.archived) return { label: 'Archived', variant: 'neutral' };
  if (agent.suspended) return { label: 'Suspended', variant: 'warning' };
  return agent.enabled ? { label: 'Enabled', variant: 'success' } : { label: 'Disabled', variant: 'neutral' };
}

const REASONS: Record<AgentSuspendedReason, string> = {
  daily_cost_limit: 'It reached its daily cost limit',
  max_tokens_per_run: 'A run used more tokens than its per-run limit',
};

export function suspensionReasonText(reason: string | null): string {
  return reason !== null && Object.hasOwn(REASONS, reason) ? REASONS[reason as AgentSuspendedReason] : 'It reached a budget limit';
}
