import {
  type AgentOutputSchemaId,
  type AgentRole,
  blockedReasonForRole,
  type Delegation,
  mergePlanningPrecedence,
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
  /** The CEO's dependencies merged with the planning precedence BA → PM → ENGINEERING_LEAD (REQ-6). */
  dependsOn: string[];
  assigneeAgentId: string | null;
  outputSchemaId: AgentOutputSchemaId | null;
  status: 'pending' | 'blocked';
  blockedReason: TaskBlockedReason | null;
}

/**
 * Turns a validated CEO delegation list into task plans. The orchestrator, not the CEO, decides: runnable roles get
 * the oldest eligible agent of that role (`eligible`, looked up by the caller), or are blocked `no_eligible_agent`;
 * roles that run in a later phase are blocked with that phase's reason (REQ-7). Agent ids never come from model output.
 */
export function planDelegations(
  delegations: readonly Delegation[],
  eligible: Partial<Record<AgentRole, string | null>>,
): PlannedTask[] {
  return mergePlanningPrecedence(delegations).map((d) => {
    const base = {
      key: d.key,
      role: d.role,
      title: d.title,
      objective: d.objective,
      acceptanceCriteria: [...d.acceptanceCriteria],
      dependsOn: [...d.dependsOn],
    };
    if (!RUNNABLE_AGENT_ROLES.includes(d.role)) {
      // Every non-runnable delegable role has a later-phase reason; the fallback only guards a future role.
      const reason = blockedReasonForRole(d.role) ?? 'no_eligible_agent';
      return { ...base, assigneeAgentId: null, outputSchemaId: null, status: 'blocked', blockedReason: reason };
    }
    const outputSchemaId = ROLE_OUTPUT_SCHEMA_IDS[d.role as keyof typeof ROLE_OUTPUT_SCHEMA_IDS];
    const agentId = eligible[d.role] ?? null;
    if (agentId === null) {
      return { ...base, assigneeAgentId: null, outputSchemaId, status: 'blocked', blockedReason: 'no_eligible_agent' };
    }
    return { ...base, assigneeAgentId: agentId, outputSchemaId, status: 'pending', blockedReason: null };
  });
}
