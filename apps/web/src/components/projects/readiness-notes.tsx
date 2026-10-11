import Link from 'next/link';
import type { Agent } from '@aico/shared';
import { Alert } from '@aico/ui';

const eligible = (agent: Agent, role: Agent['role']) => agent.role === role && agent.enabled && agent.suspendedAt === null && agent.archivedAt === null;

function RegisterLink() {
  return (
    <Link href="/organization/agents/new" className="mt-1 inline-block py-0.5 underline underline-offset-4">
      Register agent
    </Link>
  );
}

/** "Is my organization ready?" before submitting. A convenience only: nothing renders when the agents can't be loaded. */
export function ReadinessNotes({ agents }: { agents: readonly Agent[] | null }) {
  if (!agents) return null;
  const ceo = agents.find((agent) => eligible(agent, 'CEO'));
  if (!ceo) {
    return (
      <Alert variant="warning" title="No CEO agent can take this brief" className="mb-6">
        <p>Projects start with the CEO agent. Register a CEO, or re-enable a CEO that is disabled or suspended.</p>
        <RegisterLink />
      </Alert>
    );
  }
  if (!agents.some((agent) => eligible(agent, 'BUSINESS_ANALYST'))) {
    return (
      <Alert variant="info" title="No Business Analyst agent is available" className="mb-6">
        <p>The CEO will still plan the project, but tasks for a Business Analyst will be blocked.</p>
        <RegisterLink />
      </Alert>
    );
  }
  const limit = ceo.currentConfig.dailyCostLimitUsd;
  return (
    <p className="mb-6 text-sm text-muted-foreground [overflow-wrap:anywhere]">
      {ceo.name} (CEO) will receive this brief.{' '}
      {limit ? `Daily cost limit: $${limit}.` : 'No daily cost limit set; the worker’s default daily limit applies.'}
    </p>
  );
}
