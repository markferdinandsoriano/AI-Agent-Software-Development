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

/** Phase 7 ux §8.4: the token limit is the only suspension left; anything else (legacy or unknown) reads neutrally. */
const REASONS: Readonly<Record<string, string>> = {
  max_tokens_per_run: 'It went over its tokens-per-run limit',
};

export function suspensionReasonText(reason: string | null): string {
  return (reason !== null && Object.hasOwn(REASONS, reason) ? REASONS[reason] : undefined) ?? 'It was suspended';
}
