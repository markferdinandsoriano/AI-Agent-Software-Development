import type { QualityPolicyDto } from '@aico/shared';

interface AgentLike {
  role: string;
  enabled: boolean;
  archivedAt: string | null;
  suspendedAt: string | null;
}

const usable = (agent: AgentLike) => agent.enabled && agent.archivedAt === null && agent.suspendedAt === null;

/**
 * The reviewers the policy turns on that have no usable agent (Phase 5 ux §8, §11.2 item 5): coding tasks stop before
 * any model call until one exists. Security first, then QA.
 */
export function missingReviewers(policy: Pick<QualityPolicyDto, 'securityReview' | 'qaReview'>, agents: readonly AgentLike[]): ('SECURITY' | 'QA')[] {
  const missing: ('SECURITY' | 'QA')[] = [];
  if (policy.securityReview && !agents.some((agent) => agent.role === 'SECURITY' && usable(agent))) missing.push('SECURITY');
  if (policy.qaReview && !agents.some((agent) => agent.role === 'QA' && usable(agent))) missing.push('QA');
  return missing;
}
