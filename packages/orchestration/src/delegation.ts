import {
  type AgentOutputSchemaId,
  type Delegation,
  ROLE_OUTPUT_SCHEMA_IDS,
  RUNNABLE_AGENT_ROLES,
  type TaskBlockedReason,
} from '@aico/shared';

export interface PlannedTask {
  key: string;
  role: Delegation['role'];
  title: string;
  objective: string;
  acceptanceCriteria: string[];
  dependsOn: string[];
  assigneeAgentId: string | null;
  outputSchemaId: AgentOutputSchemaId | null;
  status: 'pending' | 'blocked';
  blockedReason: TaskBlockedReason | null;
}

/**
 * Turns a validated CEO delegation list into task plans. The orchestrator, not the CEO, decides: only runnable
 * roles get an agent (2A: Business Analyst, the oldest eligible one); other roles are recorded as blocked.
 * Agent ids never come from model output.
 */
export function planDelegations(
  delegations: readonly Delegation[],
  eligible: { businessAnalystAgentId: string | null },
): PlannedTask[] {
  return delegations.map((d) => {
    const base = {
      key: d.key,
      role: d.role,
      title: d.title,
      objective: d.objective,
      acceptanceCriteria: [...d.acceptanceCriteria],
      dependsOn: [...d.dependsOn],
    };
    if (!RUNNABLE_AGENT_ROLES.includes(d.role)) {
      return { ...base, assigneeAgentId: null, outputSchemaId: null, status: 'blocked', blockedReason: 'role_not_runnable_until_phase_3' };
    }
    const outputSchemaId = ROLE_OUTPUT_SCHEMA_IDS[d.role as keyof typeof ROLE_OUTPUT_SCHEMA_IDS];
    if (eligible.businessAnalystAgentId === null) {
      return { ...base, assigneeAgentId: null, outputSchemaId, status: 'blocked', blockedReason: 'no_eligible_agent' };
    }
    return { ...base, assigneeAgentId: eligible.businessAnalystAgentId, outputSchemaId, status: 'pending', blockedReason: null };
  });
}
