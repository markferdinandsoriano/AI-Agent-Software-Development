import Link from 'next/link';
import type { Agent } from '@aico/shared';
import { Alert } from '@aico/ui';
import { CODEX_REASON, providerRestriction } from '@/lib/agents/codex';

/**
 * The persistent note on an agent page when its provider restricts its role (Phase 7 ux §4.3): an engineering agent
 * saved on Codex before the API refused that pair, or a QA agent on Codex (test plans only).
 */
export function CodexAgentNote({ agent, manage }: { agent: Pick<Agent, 'id' | 'name' | 'role' | 'archivedAt' | 'currentConfig'>; manage: boolean }) {
  if (agent.archivedAt) return null;
  const restriction = providerRestriction(agent.currentConfig.provider, agent.role);
  if (restriction === null) return null;
  const title = restriction === 'refused' ? `${agent.name} can’t do its work on Codex yet` : `${agent.name} can only write test plans on Codex`;
  return (
    <Alert variant="warning" role="note" title={title} className="mb-6">
      {CODEX_REASON}{' '}
      {manage ? (
        <Link href={`/organization/agents/${agent.id}/edit`} className="inline-block py-0.5 underline underline-offset-4">
          Save a new version on a Claude model
        </Link>
      ) : (
        'An owner or admin can move it to a Claude model.'
      )}
    </Alert>
  );
}
