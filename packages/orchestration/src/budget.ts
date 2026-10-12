import type { AgentSuspendedReason } from '@aico/shared';

/**
 * The run's size guard (Phase 7: dollar limits were removed, ADR 0018; `maxTokensPerRun` stays, REQ-5). After the
 * calls: input, output and cache tokens over the agent's per-run limit end the run `budget_exceeded` and suspend the
 * agent.
 */
export function checkPostCall(input: { runTokens: number; maxTokensPerRun: number | null }): AgentSuspendedReason | null {
  if (input.maxTokensPerRun !== null && input.runTokens > input.maxTokensPerRun) return 'max_tokens_per_run';
  return null;
}
