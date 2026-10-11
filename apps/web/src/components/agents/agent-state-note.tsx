import type { Agent } from '@aico/shared';
import { Alert } from '@aico/ui';
import { suspensionReasonText } from '@/lib/agent-status';
import { formatDateTime } from '@/lib/format';

/** Static note under the agent header for archived or suspended agents (the page is not polled, so Alert is fine). */
export function AgentStateNote({ agent, manage }: { agent: Pick<Agent, 'archivedAt' | 'suspendedAt' | 'suspendedReason'>; manage: boolean }) {
  if (agent.archivedAt) {
    return (
      <Alert variant="info" title="This agent is archived" className="mb-6">
        Archived <time dateTime={agent.archivedAt}>{formatDateTime(agent.archivedAt)}</time>. It can’t be edited, enabled or given tasks. Its
        configuration history is kept so past runs stay reproducible.
      </Alert>
    );
  }
  if (agent.suspendedAt) {
    return (
      <Alert variant="warning" title="Suspended by a budget limit" className="mb-6">
        {suspensionReasonText(agent.suspendedReason)}. Suspended <time dateTime={agent.suspendedAt}>{formatDateTime(agent.suspendedAt)}</time>. It gets
        no new tasks until it’s re-enabled.{' '}
        {manage
          ? 'Re-enabling clears the suspension. Daily limits reset at 00:00 UTC; if today’s spend is still at the limit, the next run suspends it again.'
          : 'An owner or admin can re-enable it.'}
      </Alert>
    );
  }
  return null;
}
