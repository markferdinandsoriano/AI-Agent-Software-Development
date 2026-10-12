import type { Agent } from '@aico/shared';

/** The few agent fields the organization UI renders; keeps full configs (system instructions etc.) out of client payloads. */
export interface AgentSummary {
  id: string;
  name: string;
  role: Agent['role'];
  model: string;
  enabled: boolean;
  /** Suspended because a run went over its token limit (implies disabled). */
  suspended: boolean;
  departmentId: string;
}

export function toAgentSummary(agent: Agent): AgentSummary {
  return {
    id: agent.id,
    name: agent.name,
    role: agent.role,
    model: agent.currentConfig.model,
    enabled: agent.enabled,
    suspended: agent.suspendedAt !== null,
    departmentId: agent.department.id,
  };
}
